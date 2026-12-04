import { mount } from 'svelte'
import App from './App.svelte'
import { startPageRelease } from './release/page-release.ts'
import { setReleaseStale } from './release/release-notice.svelte.ts'
import './style.css'

const target = document.getElementById('app')
if (!target) throw new Error('missing #app mount point')

// This module's own address is the World page's entry script, which World names when it serves another (ui/release/).
startPageRelease(import.meta.url, setReleaseStale)
mount(App, { target })
