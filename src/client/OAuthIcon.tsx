/**
 * Key glyph for the OAuth sign-in settings navigation entry.
 *
 * Drawn on the same 16px grid and 1.3px stroke as the product outline icons,
 * inheriting the surrounding label color through `currentColor`.
 *
 * @module dsh-pi-ai-oauth/src/client/OAuthIcon
 */
import * as React from 'react'

/** Owner props supplied by the settings navigation row. */
export interface OAuthIconProps {
  /** Requested square edge in pixels. */
  size: number
  /** Whether the section is selected. */
  active: boolean
}

/**
 * Render the OAuth key icon.
 * @param props - Square size requested by the settings shell.
 * @returns The decorative SVG glyph.
 */
export function OAuthIcon({ size }: OAuthIconProps): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.3}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="11.25" cy="4.75" r="2.75" />
      <path d="M9.25 6.75 2.75 13.25" />
      <path d="M5.75 10.25 4.25 8.75" />
      <path d="M3.75 12.25 2.25 10.75" />
    </svg>
  )
}
