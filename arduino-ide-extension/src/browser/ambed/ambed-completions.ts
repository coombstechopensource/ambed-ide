import {
  PreferenceScope,
  PreferenceService,
} from '@theia/core/lib/browser/preferences';
import {
  StatusBar,
  StatusBarAlignment,
} from '@theia/core/lib/browser/status-bar/status-bar';
import { nls } from '@theia/core/lib/common/nls';
import { inject, injectable } from '@theia/core/shared/inversify';
import * as monaco from '@theia/monaco-editor-core';
import {
  Command,
  CommandRegistry,
  Contribution,
  KeybindingRegistry,
  MenuModelRegistry,
} from '../contributions/contribution';
import { ArduinoMenus } from '../menu/arduino-menus';
import { AmbedPreferences } from './ambed-preferences';
import { AmbedService } from './ambed-service';

export namespace AmbedCompletionCommands {
  export const TOGGLE: Command = {
    id: 'ambed.autocomplete.toggle',
    label: nls.localize('ambed/toggleAutocomplete', 'Toggle AI Autocompletion'),
    category: 'Ambed',
  };
  export const TRIGGER: Command = {
    id: 'ambed.autocomplete.trigger',
    label: nls.localize('ambed/triggerAutocomplete', 'Trigger AI Completion'),
    category: 'Ambed',
  };
}

const SELECTOR: monaco.languages.LanguageSelector = [
  ...['ino', 'c', 'cpp', 'h', 'hpp', 'pde'].map((language) => ({ language })),
  { scheme: 'file', pattern: '**/*.{ino,pde,c,cc,cpp,cxx,h,hh,hpp,hxx,S}' },
];
const STATUS_ID = 'ambed-ai-status';

interface CachedCompletion {
  uri: string;
  prefix: string;
  suffix: string;
  text: string;
}

@injectable()
export class AmbedCompletions
  extends Contribution
  implements monaco.languages.InlineCompletionsProvider
{
  @inject(AmbedService)
  private readonly ambedService: AmbedService;
  @inject(AmbedPreferences)
  private readonly ambedPreferences: AmbedPreferences;
  @inject(PreferenceService)
  private readonly preferenceService: PreferenceService;
  @inject(StatusBar)
  private readonly statusBar: StatusBar;

  private cached: CachedCompletion | undefined;
  private pending = 0;
  private error: string | undefined;
  private status = '';

  override onStart(): void {
    monaco.languages.registerInlineCompletionsProvider(SELECTOR, this);
    this.ambedPreferences.onPreferenceChanged(({ preferenceName }) => {
      if (preferenceName.startsWith('ambed.ai.')) {
        this.cached = undefined;
        this.error = undefined;
        this.updateStatus();
      }
    });
    this.updateStatus();
  }

  override registerCommands(registry: CommandRegistry): void {
    registry.registerCommand(AmbedCompletionCommands.TOGGLE, {
      execute: () =>
        this.preferenceService.set(
          'ambed.ai.autocomplete',
          !this.ambedPreferences['ambed.ai.autocomplete'],
          PreferenceScope.User
        ),
    });
    registry.registerCommand(AmbedCompletionCommands.TRIGGER, {
      isEnabled: () => !!this.ambedService.currentEditor(),
      execute: () =>
        this.ambedService
          .currentEditor()
          ?.getControl()
          .trigger('ambed', 'editor.action.inlineSuggest.trigger', {}),
    });
  }

  override registerKeybindings(registry: KeybindingRegistry): void {
    registry.registerKeybinding({
      command: AmbedCompletionCommands.TRIGGER.id,
      keybinding: 'alt+\\',
      when: 'editorTextFocus',
    });
  }

  override registerMenus(registry: MenuModelRegistry): void {
    registry.registerMenuAction(ArduinoMenus.TOOLS__MAIN_GROUP, {
      commandId: AmbedCompletionCommands.TOGGLE.id,
      label: AmbedCompletionCommands.TOGGLE.label,
      order: '9',
    });
  }

  async provideInlineCompletions(
    model: monaco.editor.ITextModel,
    position: monaco.Position,
    context: monaco.languages.InlineCompletionContext,
    token: monaco.CancellationToken
  ): Promise<monaco.languages.InlineCompletions | undefined> {
    const automatic =
      context.triggerKind ===
      monaco.languages.InlineCompletionTriggerKind.Automatic;
    if (
      (automatic && !this.ambedPreferences['ambed.ai.autocomplete']) ||
      context.selectedSuggestionInfo
    ) {
      return undefined;
    }
    const uri = model.uri.toString();
    const value = model.getValue();
    const offset = model.getOffsetAt(position);
    const prefix = value.slice(0, offset);
    const suffix = value.slice(offset);
    const reused = this.reuse(uri, prefix, suffix);
    if (reused) {
      return this.toCompletions(model, position, reused);
    }
    if (automatic) {
      await this.delay(
        this.ambedPreferences['ambed.ai.autocompleteDelay'],
        token
      );
    }
    if (token.isCancellationRequested) {
      return undefined;
    }
    const controller = new AbortController();
    const subscription = token.onCancellationRequested(() =>
      controller.abort()
    );
    this.pending++;
    this.updateStatus();
    try {
      const text = await this.ambedService.autocomplete(
        prefix,
        suffix,
        this.ambedService.relativePath(uri),
        controller.signal
      );
      this.error = undefined;
      if (!text || token.isCancellationRequested) {
        return undefined;
      }
      this.cached = { uri, prefix, suffix, text };
      return this.toCompletions(model, position, text);
    } catch (err) {
      if (!controller.signal.aborted) {
        this.error = err instanceof Error ? err.message : String(err);
      }
      return undefined;
    } finally {
      subscription.dispose();
      this.pending--;
      this.updateStatus();
    }
  }

  freeInlineCompletions(): void {
    return;
  }

  private delay(ms: number, token: monaco.CancellationToken): Promise<void> {
    return new Promise((resolve) => {
      if (token.isCancellationRequested) {
        resolve();
        return;
      }
      const done = () => {
        clearTimeout(timer);
        subscription.dispose();
        resolve();
      };
      const timer = setTimeout(done, ms);
      const subscription = token.onCancellationRequested(done);
    });
  }

  private reuse(
    uri: string,
    prefix: string,
    suffix: string
  ): string | undefined {
    const cached = this.cached;
    if (
      !cached ||
      cached.uri !== uri ||
      cached.suffix !== suffix ||
      !prefix.startsWith(cached.prefix)
    ) {
      return undefined;
    }
    const typed = prefix.slice(cached.prefix.length);
    return cached.text.startsWith(typed) && cached.text.length > typed.length
      ? cached.text.slice(typed.length)
      : undefined;
  }

  private toCompletions(
    model: monaco.editor.ITextModel,
    position: monaco.Position,
    text: string
  ): monaco.languages.InlineCompletions {
    const lineEnd = model.getLineMaxColumn(position.lineNumber);
    const rest = model.getValueInRange(
      new monaco.Range(
        position.lineNumber,
        position.column,
        position.lineNumber,
        lineEnd
      )
    );
    const multiline = text.includes('\n') && rest.length > 0;
    return {
      items: [
        {
          insertText: multiline ? text + rest : text,
          range: new monaco.Range(
            position.lineNumber,
            position.column,
            position.lineNumber,
            multiline ? lineEnd : position.column
          ),
        },
      ],
    };
  }

  private updateStatus(): void {
    const enabled = this.ambedPreferences['ambed.ai.autocomplete'];
    const icon = this.pending
      ? '$(loading~spin)'
      : this.error
      ? '$(warning)'
      : enabled
      ? '$(sparkle)'
      : '$(circle-slash)';
    const state = enabled
      ? nls.localize('ambed/autocompleteOn', 'AI autocompletion is on')
      : nls.localize('ambed/autocompleteOff', 'AI autocompletion is off');
    const tooltip = this.error ? `${state}\n${this.error}` : state;
    if (this.status === icon + tooltip) {
      return;
    }
    this.status = icon + tooltip;
    this.statusBar.setElement(STATUS_ID, {
      text: `${icon} Ambed`,
      alignment: StatusBarAlignment.RIGHT,
      priority: 1,
      command: AmbedCompletionCommands.TOGGLE.id,
      tooltip,
    });
  }
}
