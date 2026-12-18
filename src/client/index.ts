/**
 * Client entry for `@local/dsh-pi-ai-oauth`.
 *
 * Registers the OAuth page into the safe, list-typed `settings.section` slot.
 * The bundle only requires `react` from the browser module table; everything
 * else is self-contained.
 *
 * @module dsh-pi-ai-oauth/src/client
 */
import type { ComponentType } from 'react'
import { OAuthSection, sectionLabel } from './OAuthSection.tsx'

interface SettingsSectionOptions {
  name: 'settings.section'
  id: string
  order?: number
  label?: string | (() => string)
}

interface ClientSlots {
  inject(key: 'settings.section', callback: () => () => void): () => void
  register(options: SettingsSectionOptions, component: ComponentType<Record<string, never>>): () => void
}

interface ClientContext {
  slots: ClientSlots
}

/** Required Client services (Cordis fiber inject). */
export const inject = ['slots']

/**
 * Register the OAuth settings page once the `settings.section` slot exists.
 * @param ctx - Client plugin context carrying `slots`.
 */
export function apply(ctx: ClientContext): void {
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'dsh-pi-ai-oauth',
    order: 30,
    label: sectionLabel,
  }, OAuthSection))
}
