// The components an A2UI card may use, drawn the way the rest of the page is.
// The server names them (see server/src/choice-card.ts); nothing else can appear.

import { createComponentImplementation, type ReactComponentImplementation } from '@a2ui/react/v0_9'
import type { ReactNode } from 'react'
import { Catalog } from '@a2ui/web_core/v0_9'
import {
  ButtonApi,
  ColumnApi,
  RowApi,
  TextApi,
  TextFieldApi,
} from '@a2ui/web_core/v0_9/basic_catalog'

export const CATALOG_ID = 'zendia:catalog/v1'

const Text = createComponentImplementation(TextApi, ({ props }) => (
  <span className="choice-text">{props.text}</span>
))

// Also what Enter presses in a row with a text field.
const Button = createComponentImplementation(ButtonApi, ({ props, buildChild }) => (
  <button type="submit" className="choice-button" onClick={() => void props.action?.()}>
    {props.child ? buildChild(props.child) : null}
  </button>
))

type Child = string | { id: string; basePath?: string }

const children = (list: unknown, build: (id: string, basePath?: string) => ReactNode) =>
  (Array.isArray(list) ? (list as Child[]) : []).map((child) =>
    typeof child === 'string' ? (
      <span key={child} className="choice-slot">
        {build(child)}
      </span>
    ) : (
      <span key={child.id} className="choice-slot">
        {build(child.id, child.basePath)}
      </span>
    ),
  )

const Column = createComponentImplementation(ColumnApi, ({ props, buildChild }) => (
  <div className="choice-column">{children(props.children, buildChild)}</div>
))

const Row = createComponentImplementation(RowApi, ({ props, buildChild }) => (
  <form className="choice-row" onSubmit={(e) => e.preventDefault()}>
    {children(props.children, buildChild)}
  </form>
))

const TextField = createComponentImplementation(TextFieldApi, ({ props }) => (
  <input
    className="choice-input"
    placeholder={String(props.label ?? '')}
    aria-label={String(props.label ?? '')}
    value={String(props.value ?? '')}
    onChange={(e) => props.setValue?.(e.target.value)}
  />
))

export const catalog = new Catalog<ReactComponentImplementation>(CATALOG_ID, 'v0.9', [
  Text,
  Button,
  Column,
  Row,
  TextField,
])
