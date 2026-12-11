import URI from '@theia/core/lib/common/uri';
import { inject, injectable } from '@theia/core/shared/inversify';
import * as monaco from '@theia/monaco-editor-core';
import { EditorManager } from '@theia/editor/lib/browser/editor-manager';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { MonacoEditor } from '@theia/monaco/lib/browser/monaco-editor';
import { LibraryService } from '../../common/protocol';
import { BoardsServiceProvider } from '../boards/boards-service-provider';
import {
  CurrentSketch,
  SketchesServiceClientImpl,
} from '../sketches-service-client-impl';
import { AmbedPreferences } from './ambed-preferences';

export interface AmbedFile {
  path: string;
  content: string;
}

export interface AmbedMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface AskOptions {
  question: string;
  history?: AmbedMessage[];
  selection?: string;
  includeFiles?: boolean;
  signal?: AbortSignal;
  onToken?: (token: string) => void;
}

const FILES_LIMIT = 120000;
const LIBRARIES_TTL = 60000;
const PREFIX_LIMIT = 6000;
const SUFFIX_LIMIT = 2000;

function tail(text: string, limit: number): string {
  const start = Math.min(text.length - limit * 2, text.lastIndexOf('\n') + 1);
  return start > 0 ? text.slice(start) : text;
}

function head(text: string, limit: number): string {
  const newline = text.indexOf('\n');
  const end = Math.max(limit * 2, newline < 0 ? text.length : newline);
  return end < text.length ? text.slice(0, end) : text;
}

@injectable()
export class AmbedService {
  @inject(AmbedPreferences)
  private readonly preferences: AmbedPreferences;
  @inject(BoardsServiceProvider)
  private readonly boardsServiceProvider: BoardsServiceProvider;
  @inject(SketchesServiceClientImpl)
  private readonly sketchesServiceClient: SketchesServiceClientImpl;
  @inject(EditorManager)
  private readonly editorManager: EditorManager;
  @inject(FileService)
  private readonly fileService: FileService;
  @inject(LibraryService)
  private readonly libraryService: LibraryService;

  private libraries:
    | { fqbn: string; names: Promise<string[]>; time: number }
    | undefined;

  get endpoint(): string {
    return this.preferences['ambed.ai.endpoint'].trim().replace(/\/+$/, '');
  }

  get board(): string {
    const board = this.boardsServiceProvider.boardsConfig.selectedBoard;
    return board ? [board.name, board.fqbn].filter(Boolean).join(' ') : '';
  }

  currentEditor(): MonacoEditor | undefined {
    return MonacoEditor.getCurrent(this.editorManager);
  }

  isReadOnly(editor: MonacoEditor): boolean {
    return !!editor.getControl().getOption(monaco.editor.EditorOption.readOnly);
  }

  relativePath(uri: string): string {
    const sketch = this.sketchesServiceClient.tryGetCurrentSketch();
    const target = new URI(uri);
    const relative = CurrentSketch.isValid(sketch)
      ? new URI(sketch.uri).relative(target)
      : undefined;
    return relative ? relative.toString() : target.path.base;
  }

  async autocomplete(
    code: string,
    suffix: string,
    file: string,
    signal: AbortSignal
  ): Promise<string> {
    const before = tail(code, PREFIX_LIMIT);
    const after = head(suffix, SUFFIX_LIMIT);
    const windowed = !!(before + after).trim();
    const response = await this.post(
      '/autocomplete',
      {
        code: windowed ? before : code,
        suffix: windowed ? after : suffix,
        file,
        board: this.board,
        model: this.preferences['ambed.ai.completionModel'],
      },
      signal
    );
    const { content } = await response.json();
    return typeof content === 'string' ? content : '';
  }

  async ask(options: AskOptions): Promise<string> {
    const editor = this.currentEditor();
    const sketch = this.sketchesServiceClient.tryGetCurrentSketch();
    const files = CurrentSketch.isValid(sketch)
      ? [
          sketch.mainFileUri,
          ...sketch.otherSketchFileUris,
          ...sketch.additionalFileUris,
        ]
      : [];
    const current = editor?.uri.toString();
    const [libraries, contents] = await Promise.all([
      this.installedLibraries(),
      options.includeFiles === false
        ? Promise.resolve([])
        : this.readFiles(current ? [current, ...files] : files),
    ]);
    const { onToken } = options;
    const response = await this.post(
      '/ask',
      {
        question: options.question,
        root: CurrentSketch.isValid(sketch) ? sketch.name : '',
        file: current ? this.relativePath(current) : '',
        board: this.board,
        model: this.preferences['ambed.ai.chatModel'],
        selection: options.selection ?? '',
        structure: files.map((uri) => this.relativePath(uri)),
        libraries,
        files: contents,
        history: options.history ?? [],
        stream: !!onToken,
      },
      options.signal
    );
    if (onToken) {
      return this.readStream(response, onToken);
    }
    const { content } = await response.json();
    return typeof content === 'string' ? content : '';
  }

  private async post(
    path: string,
    body: unknown,
    signal?: AbortSignal
  ): Promise<Response> {
    if (!this.endpoint) {
      throw new Error('The Ambed AI endpoint is not configured.');
    }
    let response: Response;
    try {
      response = await fetch(this.endpoint + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      });
    } catch (err) {
      if (signal?.aborted) {
        throw err;
      }
      throw new Error(
        `Could not reach the Ambed AI service at ${this.endpoint}.`
      );
    }
    if (!response.ok) {
      const data = await response.json().catch(() => undefined);
      throw new Error(
        (typeof data?.error === 'string' && data.error) ||
          `Ambed AI request failed (${response.status}).`
      );
    }
    return response;
  }

  private async readStream(
    response: Response,
    onToken: (token: string) => void
  ): Promise<string> {
    if (!response.body) {
      return '';
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let text = '';
    for (;;) {
      const { done, value } = await reader.read();
      buffer += decoder
        .decode(value, { stream: !done })
        .replace(/\r\n?/g, '\n');
      const events = buffer.split('\n\n');
      buffer = done ? '' : events.pop() ?? '';
      for (const event of events) {
        const data = event
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).replace(/^ /, ''))
          .join('\n');
        if (!data) {
          continue;
        }
        if (data === '[DONE]') {
          reader.cancel().catch(() => undefined);
          return text;
        }
        const parsed = JSON.parse(data);
        if (parsed.error) {
          throw new Error(
            typeof parsed.error === 'string'
              ? parsed.error
              : JSON.stringify(parsed.error)
          );
        }
        if (parsed.content) {
          text += parsed.content;
          onToken(parsed.content);
        }
      }
      if (done) {
        return text;
      }
    }
  }

  private installedLibraries(): Promise<string[]> {
    const fqbn =
      this.boardsServiceProvider.boardsConfig.selectedBoard?.fqbn ?? '';
    const cached = this.libraries;
    if (cached?.fqbn === fqbn && Date.now() - cached.time < LIBRARIES_TTL) {
      return cached.names;
    }
    const names: Promise<string[]> = this.libraryService
      .list({ fqbn: fqbn || undefined })
      .then(
        (packages) =>
          packages.map((pkg) =>
            pkg.installedVersion
              ? `${pkg.name}@${pkg.installedVersion}`
              : pkg.name
          ),
        () => {
          if (this.libraries?.names === names) {
            this.libraries = undefined;
          }
          return [];
        }
      );
    this.libraries = { fqbn, names, time: Date.now() };
    return names;
  }

  private async readFiles(uris: string[]): Promise<AmbedFile[]> {
    const unique = [...new Set(uris)];
    const contents = await Promise.all(
      unique.map(async (uri) => {
        const model = monaco.editor.getModel(monaco.Uri.parse(uri));
        if (model) {
          return model.getValue();
        }
        try {
          return (await this.fileService.read(new URI(uri))).value;
        } catch {
          return undefined;
        }
      })
    );
    const files: AmbedFile[] = [];
    let size = 0;
    unique.forEach((uri, index) => {
      const content = contents[index];
      if (content === undefined || size + content.length > FILES_LIMIT) {
        return;
      }
      size += content.length;
      files.push({ path: this.relativePath(uri), content });
    });
    return files;
  }
}

export function extractCode(markdown: string): string | undefined {
  const match = /```[^\n]*\n([\s\S]*?)```/.exec(markdown);
  return match ? match[1].replace(/\n$/, '') : undefined;
}
