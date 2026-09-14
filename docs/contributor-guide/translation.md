# Translator Guide

The text of the Ambed IDE user interface is translated into several languages. The language can be selected in the dialog opened via **File > Preferences** in the Ambed IDE menus (**Ambed IDE > Preferences** for macOS users).

Translating text and improving on existing translations is a valuable contribution to the project, helping make Ambed IDE accessible to everyone.

The translations for the text found in Ambed IDE come from several sources:

## Ambed IDE Text

The text of the Ambed IDE application can be translated to the following languages:

- čeština (Czech)
- Deutsch (German)
- Dutch
- español (Spanish)
- français (French)
- italiano (Italian)
- magyar (Hungarian)
- polski (Polish)
- português (Portuguese)
- Türkçe (Turkish)
- български (Bulgarian)
- русский (Russian)
- українська (Ukrainian)
- 한국어 (Korean)
- 中文(简体) (Chinese Simplified)
- 中文(繁體) (Chinese Traditional)
- 日本語 (Japanese)

---

⚠ Unfortunately the 3rd party localization framework used by the Ambed IDE application imposes a technical restriction to that set of languages. Unless a language is supported by that framework, it cannot be supported in Ambed IDE. This inherited limitation is documented in the upstream Arduino IDE issue [`arduino/arduino-ide#1447`](https://github.com/arduino/arduino-ide/issues/1447).
If a new language becomes available through the framework, it will be added to the above list. When that happens, we may consider adding support for that language to Ambed IDE.
Meanwhile we will continue to accept contributions for other languages, but be aware that we cannot say if and when those languages will become available in Ambed IDE.

There is no technical limitation on the set of languages to which **Arduino CLI** can be translated. If you would like to contribute translations for a language not on the above list, you are welcome to [contribute to the **Arduino CLI** project](#arduino-cli-text).

---

Existing translations of Ambed IDE's text originate from the upstream "**Arduino IDE 2.0**" project on the **Transifex** localization platform:

https://explore.transifex.com/arduino-1/ide2/

## Base Application Text

Ambed IDE leverages the localization data available for the [**VS Code**](https://code.visualstudio.com/) editor to localize shared UI text. This reduces the translation work required to add a new language to the text specific to the Ambed IDE project.

For this reason, some of Ambed IDE's text is not found in the **Transifex** project. Suggestions for corrections or improvement to this text are made by submitting an issue to the `microsoft/vscode-loc` GitHub repository.

Before submitting an issue, please check the existing issues to make sure it wasn't already reported:<br />
https://github.com/microsoft/vscode-loc/issues

After that, submit an issue here:<br />
https://github.com/microsoft/vscode-loc/issues/new

## Arduino CLI Text

The [**Arduino CLI**](https://arduino.github.io/arduino-cli/latest/) tool handles non-GUI operations for Ambed IDE. Some of the text printed in the "**Output**" panel and in notifications originates from **Arduino CLI**.

Translations of Arduino CLI's text is done in the "**Arduino CLI**" Transifex project:

https://explore.transifex.com/arduino-1/arduino-cli/
