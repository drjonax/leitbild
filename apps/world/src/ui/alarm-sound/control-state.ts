import type { AlarmTone } from '../../features/displays/alerts/audible.ts'
import type { AlarmSoundView } from './alarm-sound.ts'

/** What the alarm sound's control shows for a view, wherever it stands (the map's stack or a screen's corner). */
export interface AlarmSoundControlState {
  readonly visible: boolean
  readonly icon: 'sounding' | 'muted' | 'blocked'
  readonly label: string
  /** A mute toggle's state; null where a press asks the browser to let the page sound. */
  readonly pressed: boolean | null
  readonly title: string
}

const toneWords: Readonly<Record<AlarmTone, string>> = { alarm: 'alarm tone', warning: 'warning tone', caution: 'caution tone' }

export const alarmSoundControlState = (view: AlarmSoundView): AlarmSoundControlState => {
  if (view.kind === 'quiet') return { visible: false, icon: 'sounding', label: 'Mute alarm sound', pressed: false, title: '' }
  const tone = toneWords[view.tone]
  if (view.kind === 'sounding') return { visible: true, icon: 'sounding', label: 'Mute alarm sound', pressed: false, title: `Mute alarm sound (${tone}). Only this browser goes quiet; the alarms stay unacknowledged.` }
  if (view.kind === 'muted') return { visible: true, icon: 'muted', label: 'Mute alarm sound', pressed: true, title: `Alarm sound muted in this browser: the ${tone} is held back. Press to hear it.` }
  return { visible: true, icon: 'blocked', label: 'Turn on alarm sound', pressed: null, title: `The browser holds back the ${tone} until this screen is pressed. Press to hear it.` }
}
