import { mount } from 'svelte'
import App from './App.svelte'
import { startPageRelease } from './release/page-release.ts'
import { setReleaseStale } from './release/release-notice.svelte.ts'
import './style.css'

const target = document.getElementById('app')
if (!target) throw new Error('missing #app mount point')

// This module's own address is the World page's entry script, which the page's HTML names until a release (ui/release/).
// A Run's live connection tells the page of a release when it comes back (ControlSurfaceRoute.svelte); without a Run,
// a part that does not load does.
startPageRelease(import.meta.url, setReleaseStale, null)
mount(App, { target })
