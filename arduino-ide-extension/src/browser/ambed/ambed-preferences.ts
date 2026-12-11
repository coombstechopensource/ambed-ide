import {
  PreferenceContribution,
  PreferenceProxy,
  PreferenceSchema,
  PreferenceService,
  createPreferenceProxy,
} from '@theia/core/lib/browser/preferences';
import { nls } from '@theia/core/lib/common/nls';
import { interfaces } from '@theia/core/shared/inversify';

export const AmbedConfigSchema: PreferenceSchema = {
  type: 'object',
  properties: {
    'ambed.ai.endpoint': {
      type: 'string',
      default: 'https://inference.ambed.cc',
      description: nls.localize(
        'ambed/preferences/endpoint',
        'URL of the Ambed inference API used for autocompletion and chat.'
      ),
    },
    'ambed.ai.autocomplete': {
      type: 'boolean',
      default: true,
      description: nls.localize(
        'ambed/preferences/autocomplete',
        'Show AI inline completions while typing.'
      ),
    },
    'ambed.ai.autocompleteDelay': {
      type: 'number',
      default: 250,
      minimum: 0,
      maximum: 5000,
      description: nls.localize(
        'ambed/preferences/autocompleteDelay',
        'Milliseconds to wait after typing stops before requesting a completion.'
      ),
    },
    'ambed.ai.completionModel': {
      type: 'string',
      default: '',
      description: nls.localize(
        'ambed/preferences/completionModel',
        'OpenRouter model ID used for completions. Leave empty to use the server default.'
      ),
    },
    'ambed.ai.chatModel': {
      type: 'string',
      default: '',
      description: nls.localize(
        'ambed/preferences/chatModel',
        'OpenRouter model ID used for chat. Leave empty to use the server default.'
      ),
    },
  },
};

export interface AmbedConfiguration {
  'ambed.ai.endpoint': string;
  'ambed.ai.autocomplete': boolean;
  'ambed.ai.autocompleteDelay': number;
  'ambed.ai.completionModel': string;
  'ambed.ai.chatModel': string;
}

export const AmbedPreferences = Symbol('AmbedPreferences');
export type AmbedPreferences = PreferenceProxy<AmbedConfiguration>;

export function bindAmbedPreferences(bind: interfaces.Bind): void {
  bind(AmbedPreferences)
    .toDynamicValue((ctx) =>
      createPreferenceProxy(
        ctx.container.get<PreferenceService>(PreferenceService),
        AmbedConfigSchema
      )
    )
    .inSingletonScope();
  bind(PreferenceContribution).toConstantValue({ schema: AmbedConfigSchema });
}
