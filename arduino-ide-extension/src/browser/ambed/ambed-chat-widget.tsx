import React from '@theia/core/shared/react';
import * as DOMPurify from '@theia/core/shared/dompurify';
import markdownit = require('@theia/core/shared/markdown-it');
import { inject, injectable } from '@theia/core/shared/inversify';
import { codicon, Message, ReactWidget } from '@theia/core/lib/browser/widgets';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import { StatefulWidget } from '@theia/core/lib/browser/shell/shell-layout-restorer';
import { ClipboardService } from '@theia/core/lib/browser/clipboard-service';
import { WindowService } from '@theia/core/lib/browser/window/window-service';
import { MessageService } from '@theia/core/lib/common/message-service';
import { nls } from '@theia/core/lib/common/nls';
import { EditorManager } from '@theia/editor/lib/browser/editor-manager';
import { AmbedMessage, AmbedService } from './ambed-service';

export interface AmbedAttachment {
  file: string;
  startLine: number;
  endLine: number;
  code: string;
}

interface ChatEntry extends AmbedMessage {
  attachment?: AmbedAttachment;
  error?: string;
  streaming?: boolean;
}

type Segment =
  | { kind: 'text'; value: string }
  | { kind: 'code'; language: string; value: string };

type Part =
  | { kind: 'html'; html: string }
  | { kind: 'code'; language: string; value: string };

interface Rendered {
  content: string;
  parts: Part[];
  html: Map<string, string>;
}

const SUGGESTIONS = [
  nls.localize('ambed/chat/suggestExplain', 'Explain what this sketch does'),
  nls.localize('ambed/chat/suggestBugs', 'Find bugs in the current file'),
  nls.localize(
    'ambed/chat/suggestBlink',
    'Write a sketch that fades an LED with PWM'
  ),
];

function segments(text: string): Segment[] {
  const result: Segment[] = [];
  let buffer: string[] = [];
  let fence: { marker: string; language: string } | undefined;
  const flush = () => {
    const value = buffer.join('\n');
    if (fence) {
      result.push({ kind: 'code', language: fence.language, value });
    } else if (value.trim()) {
      result.push({ kind: 'text', value });
    }
    buffer = [];
  };
  for (const line of text.split('\n')) {
    const match = /^\s*(`{3,}|~{3,})\s*([\w+#.-]*)/.exec(line);
    if (match && !fence) {
      flush();
      fence = { marker: match[1], language: match[2] };
    } else if (
      fence &&
      line.trim().startsWith(fence.marker) &&
      !line.trim().slice(fence.marker.length).trim()
    ) {
      flush();
      fence = undefined;
    } else {
      buffer.push(line);
    }
  }
  flush();
  return result;
}

@injectable()
export class AmbedChatWidget extends ReactWidget implements StatefulWidget {
  static readonly ID = 'ambed-chat';
  static readonly LABEL = nls.localize('ambed/chat/title', 'Ambed Chat');

  @inject(AmbedService)
  private readonly ambedService: AmbedService;
  @inject(ClipboardService)
  private readonly clipboardService: ClipboardService;
  @inject(WindowService)
  private readonly windowService: WindowService;
  @inject(MessageService)
  private readonly messageService: MessageService;
  @inject(EditorManager)
  private readonly editorManager: EditorManager;
  @inject(ApplicationShell)
  private readonly shell: ApplicationShell;

  private readonly markdown = markdownit({ linkify: true });
  private readonly rendered = new WeakMap<ChatEntry, Rendered>();
  private entries: ChatEntry[] = [];
  private input = '';
  private attachment: AmbedAttachment | undefined;
  private includeFiles = true;
  private controller: AbortController | undefined;
  private textarea: HTMLTextAreaElement | null = null;
  private list: HTMLDivElement | null = null;
  private stick = true;
  private frame: number | undefined;

  constructor() {
    super();
    this.id = AmbedChatWidget.ID;
    this.title.label = AmbedChatWidget.LABEL;
    this.title.caption = AmbedChatWidget.LABEL;
    this.title.iconClass = codicon('sparkle');
    this.title.closable = true;
    this.addClass('ambed-chat');
    this.node.tabIndex = -1;
    this.scrollOptions = undefined;
    this.update();
  }

  get busy(): boolean {
    return !!this.controller;
  }

  storeState(): object {
    return {
      entries: this.entries
        .filter((entry) => !entry.streaming)
        .map(({ role, content, attachment, error }) => ({
          role,
          content,
          attachment,
          error,
        })),
      includeFiles: this.includeFiles,
    };
  }

  restoreState(state: object): void {
    const { entries, includeFiles } = state as {
      entries?: ChatEntry[];
      includeFiles?: boolean;
    };
    this.entries = Array.isArray(entries) ? entries : [];
    this.includeFiles = includeFiles !== false;
    this.update();
  }

  attach(attachment: AmbedAttachment | undefined): void {
    this.attachment = attachment;
    this.update();
  }

  focusInput(attempts = 20): void {
    if (this.textarea && this.isVisible) {
      this.textarea.focus();
      if (document.activeElement === this.textarea) {
        return;
      }
    }
    if (attempts > 0) {
      setTimeout(() => this.focusInput(attempts - 1), 25);
    }
  }

  clear(): void {
    this.stop();
    this.entries = [];
    this.attachment = undefined;
    this.stick = true;
    this.update();
    this.focusInput();
  }

  stop(): void {
    this.controller?.abort();
  }

  async send(question: string, attachment = this.attachment): Promise<void> {
    question = question.trim();
    if (!question || this.busy) {
      return;
    }
    const history: AmbedMessage[] = [];
    this.entries.forEach((entry, index) => {
      const reply = this.entries[index + 1];
      const answered =
        entry.role === 'user'
          ? reply?.role === 'assistant' && !reply.error && !!reply.content
          : !entry.error && !!entry.content;
      if (answered) {
        history.push({ role: entry.role, content: entry.content });
      }
    });
    const answer: ChatEntry = {
      role: 'assistant',
      content: '',
      streaming: true,
    };
    this.entries.push({ role: 'user', content: question, attachment }, answer);
    this.input = '';
    if (this.textarea) {
      this.textarea.style.height = '';
    }
    this.attachment = undefined;
    this.stick = true;
    const controller = new AbortController();
    this.controller = controller;
    this.update();
    try {
      await this.ambedService.ask({
        question,
        history,
        selection: attachment?.code,
        includeFiles: this.includeFiles,
        signal: controller.signal,
        onToken: (token) => {
          answer.content += token;
          this.scheduleUpdate();
        },
      });
    } catch (err) {
      if (!controller.signal.aborted) {
        answer.error = err instanceof Error ? err.message : String(err);
      }
    } finally {
      answer.streaming = false;
      this.controller = undefined;
      this.update();
    }
  }

  override dispose(): void {
    this.stop();
    if (this.frame !== undefined) {
      cancelAnimationFrame(this.frame);
      this.frame = undefined;
    }
    super.dispose();
  }

  protected override onActivateRequest(msg: Message): void {
    super.onActivateRequest(msg);
    (this.textarea ?? this.node).focus();
    this.focusInput();
  }

  protected override onUpdateRequest(msg: Message): void {
    super.onUpdateRequest(msg);
    requestAnimationFrame(() => {
      if (this.stick && this.list) {
        this.list.scrollTop = this.list.scrollHeight;
      }
    });
  }

  private parts(entry: ChatEntry): Part[] {
    const previous = this.rendered.get(entry);
    if (previous?.content === entry.content) {
      return previous.parts;
    }
    const html = new Map<string, string>();
    const parts = segments(entry.content).map((segment): Part => {
      if (segment.kind === 'code') {
        return segment;
      }
      const value =
        html.get(segment.value) ??
        previous?.html.get(segment.value) ??
        DOMPurify.sanitize(this.markdown.render(segment.value));
      html.set(segment.value, value);
      return { kind: 'html', html: value };
    });
    this.rendered.set(entry, { content: entry.content, parts, html });
    return parts;
  }

  private scheduleUpdate(): void {
    if (this.frame === undefined) {
      this.frame = requestAnimationFrame(() => {
        this.frame = undefined;
        this.update();
      });
    }
  }

  private insert(code: string): void {
    const editor = this.ambedService.currentEditor();
    if (!editor) {
      this.messageService.warn(
        nls.localize('ambed/chat/noEditor', 'Open a file to insert code into.')
      );
      return;
    }
    if (this.ambedService.isReadOnly(editor)) {
      this.messageService.warn(
        nls.localize(
          'ambed/readOnly',
          'This file is read-only, so Ambed cannot change it.'
        )
      );
      return;
    }
    const control = editor.getControl();
    const selection = control.getSelection();
    if (!selection) {
      return;
    }
    control.pushUndoStop();
    control.executeEdits('ambed', [
      { range: selection, text: code, forceMoveMarkers: true },
    ]);
    control.pushUndoStop();
    const widget = this.editorManager.currentEditor;
    if (widget) {
      this.shell.activateWidget(widget.id);
    }
  }

  private readonly listRef = (element: HTMLDivElement | null) => {
    this.list = element;
  };

  private readonly textareaRef = (element: HTMLTextAreaElement | null) => {
    this.textarea = element;
  };

  private readonly onListScroll = () => {
    if (this.list) {
      this.stick =
        this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight <
        40;
    }
  };

  private readonly onMarkdownClick = (event: React.MouseEvent) => {
    const anchor = (event.target as HTMLElement).closest('a');
    if (anchor) {
      event.preventDefault();
      const href = anchor.getAttribute('href');
      if (href && /^https?:/i.test(href)) {
        this.windowService.openNewWindow(href, { external: true });
      }
    }
  };

  private readonly onKeyDown = (event: React.KeyboardEvent) => {
    if (
      event.key === 'Enter' &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      this.send(this.input);
    } else if (event.key === 'Escape' && this.busy) {
      this.stop();
    }
  };

  private readonly onInput = (
    event: React.ChangeEvent<HTMLTextAreaElement>
  ) => {
    this.input = event.target.value;
    event.target.style.height = 'auto';
    event.target.style.height = `${Math.min(event.target.scrollHeight, 200)}px`;
    this.update();
  };

  protected render(): React.ReactNode {
    return (
      <div className="ambed-chat-container">
        <div
          className="ambed-chat-messages"
          ref={this.listRef}
          onScroll={this.onListScroll}
        >
          {this.entries.length
            ? this.entries.map((entry, index) => this.renderEntry(entry, index))
            : this.renderWelcome()}
        </div>
        {this.renderComposer()}
      </div>
    );
  }

  private renderWelcome(): React.ReactNode {
    return (
      <div className="ambed-chat-welcome">
        <div className={`ambed-chat-welcome-icon ${codicon('sparkle')}`} />
        <h3>{nls.localize('ambed/chat/welcome', 'Ask Ambed anything')}</h3>
        <p>
          {nls.localize(
            'ambed/chat/welcomeDetail',
            'Ambed knows your sketch, board and installed libraries. Select code and press {0} to ask about it, or {1} to edit it in place.',
            '⌘/Ctrl+L',
            '⌘/Ctrl+I'
          )}
        </p>
        {SUGGESTIONS.map((suggestion) => (
          <button
            key={suggestion}
            className="ambed-chat-suggestion"
            onClick={() => this.send(suggestion)}
          >
            {suggestion}
          </button>
        ))}
      </div>
    );
  }

  private renderEntry(entry: ChatEntry, index: number): React.ReactNode {
    return (
      <div key={index} className={`ambed-chat-entry ${entry.role}`}>
        <div className="ambed-chat-role">
          {entry.role === 'user'
            ? nls.localize('ambed/chat/you', 'You')
            : 'Ambed'}
        </div>
        {entry.attachment && this.renderAttachment(entry.attachment)}
        {entry.role === 'user' ? (
          <div className="ambed-chat-text">{entry.content}</div>
        ) : (
          this.parts(entry).map((part, key) =>
            part.kind === 'code' ? (
              this.renderCode(part.language, part.value, key)
            ) : (
              <div
                key={key}
                className="ambed-chat-markdown"
                onClick={this.onMarkdownClick}
                dangerouslySetInnerHTML={{ __html: part.html }}
              />
            )
          )
        )}
        {entry.streaming && !entry.content && (
          <div className="ambed-chat-thinking">
            <span className={`${codicon('loading')} codicon-modifier-spin`} />
            {nls.localize('ambed/chat/thinking', 'Thinking…')}
          </div>
        )}
        {entry.role === 'assistant' &&
          !entry.streaming &&
          !entry.content &&
          !entry.error && (
            <div className="ambed-chat-thinking">
              {nls.localize('ambed/chat/stopped', 'Stopped.')}
            </div>
          )}
        {entry.error && <div className="ambed-chat-error">{entry.error}</div>}
      </div>
    );
  }

  private renderAttachment(
    attachment: AmbedAttachment,
    removable = false
  ): React.ReactNode {
    const lines =
      attachment.startLine === attachment.endLine
        ? `${attachment.startLine}`
        : `${attachment.startLine}-${attachment.endLine}`;
    return (
      <div className="ambed-chat-attachment" title={attachment.code}>
        <span className={codicon('code')} />
        <span className="ambed-chat-attachment-label">
          {attachment.file}:{lines}
        </span>
        {removable && (
          <span
            className={`ambed-chat-attachment-remove ${codicon('close')}`}
            onClick={() => this.attach(undefined)}
          />
        )}
      </div>
    );
  }

  private renderCode(
    language: string,
    code: string,
    key: number
  ): React.ReactNode {
    return (
      <div key={key} className="ambed-chat-code">
        <div className="ambed-chat-code-header">
          <span>{language || 'code'}</span>
          <span className="ambed-chat-code-actions">
            <button
              className="ambed-chat-code-action"
              title={nls.localize('ambed/chat/copy', 'Copy')}
              onClick={() => this.clipboardService.writeText(code)}
            >
              <span className={codicon('copy')} />
            </button>
            <button
              className="ambed-chat-code-action"
              title={nls.localize(
                'ambed/chat/insert',
                'Insert at cursor or replace selection'
              )}
              onClick={() => this.insert(code)}
            >
              <span className={codicon('insert')} />
            </button>
          </span>
        </div>
        <pre>
          <code>{code}</code>
        </pre>
      </div>
    );
  }

  private renderComposer(): React.ReactNode {
    return (
      <div className="ambed-chat-composer">
        {this.attachment && this.renderAttachment(this.attachment, true)}
        <textarea
          ref={this.textareaRef}
          className="theia-input ambed-chat-input"
          rows={3}
          value={this.input}
          placeholder={nls.localize(
            'ambed/chat/placeholder',
            'Ask about your sketch…'
          )}
          onChange={this.onInput}
          onKeyDown={this.onKeyDown}
        />
        <div className="ambed-chat-footer">
          <label className="ambed-chat-option">
            <input
              type="checkbox"
              checked={this.includeFiles}
              onChange={(event) => {
                this.includeFiles = event.target.checked;
                this.update();
              }}
            />
            {nls.localize('ambed/chat/includeFiles', 'Include sketch files')}
          </label>
          {this.busy ? (
            <button
              className="theia-button secondary"
              onClick={() => this.stop()}
            >
              {nls.localize('ambed/chat/stop', 'Stop')}
            </button>
          ) : (
            <button
              className="theia-button"
              disabled={!this.input.trim()}
              onClick={() => this.send(this.input)}
            >
              {nls.localize('ambed/chat/send', 'Send')}
            </button>
          )}
        </div>
      </div>
    );
  }
}
