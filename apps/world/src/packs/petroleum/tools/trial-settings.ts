// TRIAL: the numerical trial settings from the command line: `newton=100,flash=10,step=5,blend=1000,lowDrop=100,halfLine=1`
// (kernel/case/rc47.ts), any of them.
import type { TrialF2Settings } from '../kernel/case/rc47.ts'

const names: ReadonlyArray<string> = ['newton', 'flash', 'step', 'blend', 'lowDrop', 'halfLine']
export const trialSettingsOf = (text: string): TrialF2Settings => {
  const given = text.split(',').map(item => item.split('='))
  if (given.some(([name, value]) => !names.includes(name!) || !(Number(value) > 0))) throw new Error(`unsupported: --trial ${text}; it takes ${names.join(', ')}, each with a number above 0`)
  return Object.fromEntries(given.map(([name, value]) => [name, Number(value)]))
}
