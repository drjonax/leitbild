// The numerical settings from the command line: a name (`simplified`, the default, or `fine`), or any of
// `newton=100,flash=10,step=5,blend=500,lowDrop=100,halfLine=1,warn=1` (kernel/case/rc47.ts) for a trial.
import { f2SettingsByName, type F2Settings, type F2SettingsName } from '../kernel/case/rc47.ts'

const names: ReadonlyArray<string> = ['newton', 'flash', 'step', 'blend', 'lowDrop', 'halfLine', 'warn']
export const f2SettingsOf = (text: string): F2SettingsName | F2Settings => {
  if (Object.hasOwn(f2SettingsByName, text)) return text as F2SettingsName
  const given = text.split(',').map(item => item.split('='))
  if (given.some(([name, value]) => !names.includes(name!) || !(Number(value) > 0))) throw new Error(`unsupported: settings ${text}; a name (${Object.keys(f2SettingsByName).join(', ')}), or ${names.join(', ')}, each with a number above 0`)
  return Object.fromEntries(given.map(([name, value]) => [name, Number(value)]))
}
