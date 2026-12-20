import { useEffect, useRef, useState } from 'react'
import { api, defaultModel, type Status } from './api.ts'
import {
  modelRoles,
  providers,
  type Choice,
  type ModelRole,
  type Provider,
  type RoleOverrides,
} from '../shared/chat.ts'
import { isChoiceAvailable, modelRoleLabels } from './model-choice.ts'
import { applyTheme, readTheme, themes, type ThemeId } from './theme.ts'

function fuzzyModelMatches(models: string[], query: string): string[] {
  const q = query.trim().toLowerCase()
  if (!q) return models
  const scored: { m: string; score: number }[] = []
  for (const m of models) {
    const text = m.toLowerCase()
    let score = 0
    let ti = 0
    let prev = -2
    let ok = true
    for (const ch of q) {
      const idx = text.indexOf(ch, ti)
      if (idx < 0) {
        ok = false
        break
      }
      if (idx === prev + 1) score += 15
      if (idx === 0 || !/[a-z0-9]/.test(text[idx - 1])) score += 10
      score -= idx - prev - 1
      prev = idx
      ti = idx + 1
    }
    if (!ok) continue
    if (text.includes(q)) score += 50 - text.indexOf(q)
    score -= text.length * 0.05
    scored.push({ m, score })
  }
  return scored.sort((a, b) => b.score - a.score).map((x) => x.m)
}
function ModelPicker({
  choice,
  options,
  onChange,
  ariaLabel,
}: {
  choice: Choice
  options: string[]
  onChange: (model: string) => void
  ariaLabel: string
}) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const matches = fuzzyModelMatches(options, query)
  return (
    <span className="modelPicker">
      <input
        value={open ? query : choice.model}
        placeholder="Search models…"
        onFocus={() => {
          setQuery('')
          setOpen(true)
        }}
        onChange={(e) => {
          setQuery(e.target.value)
          setOpen(true)
        }}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setOpen(false)
          if (e.key === 'Enter') {
            const first = matches[0]
            if (first) {
              onChange(first)
              setOpen(false)
            }
          }
        }}
        style={{ width: '100%', boxSizing: 'border-box' }}
        aria-label={ariaLabel}
      />
      {open && (
        <div className="modelMenu">
          {matches.slice(0, 80).map((m) => (
            <button
              key={m}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault()
                onChange(m)
                setOpen(false)
                setQuery('')
              }}
              style={{
                display: 'block',
                width: '100%',
                textAlign: 'left',
                padding: '6px 10px',
                fontSize: 13,
                background: m === choice.model ? 'var(--line)' : 'transparent',
              }}
            >
              {m}
            </button>
          ))}
          {matches.length === 0 && (
            <p style={{ margin: 0, padding: '6px 10px', fontSize: 13 }}>No models match.</p>
          )}
        </div>
      )}
    </span>
  )
}

const tabs = [
  { id: 'connections', label: 'Connections' },
  { id: 'tutor', label: 'Tutor' },
  { id: 'models', label: 'Models' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'data', label: 'Data' },
] as const
type SettingsTab = (typeof tabs)[number]['id']

export function Settings({
  status,
  choice,
  choose,
  refresh,
  roleOverrides,
  onRoleChange,
}: {
  status: Status
  choice: Choice
  choose: (c: Choice) => void
  refresh: () => Promise<void>
  roleOverrides: RoleOverrides
  onRoleChange: (role: ModelRole, choice: Choice | null) => void
}) {
  const [tab, setTab] = useState<SettingsTab>('connections')
  const [key, setKey] = useState('')
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)
  const [relay, setRelay] = useState<{ enabled: boolean; phase: string; room: string | null }>()
  const [darkPages, setDarkPages] = useState(() => localStorage.getItem('manta-dark-pages') !== '0')
  const [smoothStream, setSmoothStream] = useState(() => localStorage.getItem('manta-smooth-stream') !== '0')
  const [studyDayHour, setStudyDayHour] = useState(5)
  const [themeId, setThemeId] = useState<ThemeId>(() => readTheme())
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  useEffect(() => {
    void api('settings')
      .then((s) => setStudyDayHour((s as { studyDayStartHour: number }).studyDayStartHour))
      .catch(() => {})
  }, [])
  useEffect(() => {
    void api('relay/status')
      .then(setRelay)
      .catch(() => setRelay({ enabled: false, phase: 'unavailable', room: null }))
  }, [])
  const { catalog, login } = status
  function pick(provider: Provider) {
    choose({ ...choice, provider, model: defaultModel(provider, catalog[provider].models) })
  }
  function selectTheme(id: ThemeId) {
    applyTheme(id)
    setThemeId(id)
  }
  function moveTab(from: SettingsTab, dir: 1 | -1) {
    const index = tabs.findIndex((item) => item.id === from)
    const next = tabs[(index + dir + tabs.length) % tabs.length]
    setTab(next.id)
    setError('')
    tabRefs.current[next.id]?.focus()
  }
  async function request(path: string, data: object = {}) {
    const popup = path === 'login' ? window.open('about:blank', '_blank') : null
    if (path === 'login' && !popup) {
      setError('Allow popups to open ChatGPT sign-in.')
      return
    }
    setWorking(true)
    setError('')
    try {
      const response = await api(path, data)
      if (popup) {
        if (!response.url) throw Error()
        popup.opener = null
        popup.location.replace(response.url)
        if (choice.provider !== 'openai-codex') pick('openai-codex')
      }
      if (path === 'key') {
        setKey('')
        if (choice.provider !== 'openrouter') pick('openrouter')
      }
      await refresh()
    } catch {
      popup?.close()
      setError('Unable to update connection. Try again.')
    } finally {
      setWorking(false)
    }
  }
  return (
    <div className="settings">
      <div
        className="settingsTabs"
        role="tablist"
        aria-label="Settings sections"
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight') moveTab(tab, 1)
          if (e.key === 'ArrowLeft') moveTab(tab, -1)
        }}
      >
        {tabs.map((item) => (
          <button
            key={item.id}
            ref={(el) => {
              tabRefs.current[item.id] = el
            }}
            type="button"
            role="tab"
            id={`settings-tab-${item.id}`}
            aria-selected={tab === item.id}
            aria-controls={`settings-panel-${item.id}`}
            tabIndex={tab === item.id ? 0 : -1}
            onClick={() => {
              setTab(item.id)
              setError('')
            }}
          >
            {item.label}
          </button>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
      <div
        className="settingsPanel"
        role="tabpanel"
        id={`settings-panel-${tab}`}
        aria-labelledby={`settings-tab-${tab}`}
      >
        {tab === 'connections' && (
          <>
            <h3>Connections</h3>
            {providers.map((p) => {
              const item = catalog[p]
              return (
                <div className="connection" key={p}>
                  <strong>{p === 'openrouter' ? 'OpenRouter' : 'ChatGPT subscription'}</strong>
                  {item.connected ? (
                    <div className="row between">
                      <span className="green">
                        Configured{item.environment ? ' via environment' : ''}
                      </span>
                      {!item.environment && (
                        <button disabled={working} onClick={() => request('logout', { provider: p })}>
                          Disconnect
                        </button>
                      )}
                    </div>
                  ) : p === 'openrouter' ? (
                    <form
                      className="row"
                      onSubmit={(e) => {
                        e.preventDefault()
                        request('key', { key })
                      }}
                    >
                      <input
                        required
                        aria-label="OpenRouter API key"
                        autoComplete="off"
                        type="password"
                        placeholder="sk-or-…"
                        value={key}
                        onChange={(e) => setKey(e.target.value)}
                      />
                      <button disabled={working || !key.trim()}>Save key</button>
                    </form>
                  ) : login === 'waiting' ? (
                    <div className="row">
                      Waiting for browser… <button onClick={() => request('cancel')}>Cancel</button>
                    </div>
                  ) : (
                    <button className="primary" disabled={working} onClick={() => request('login')}>
                      Sign in with ChatGPT
                    </button>
                  )}
                </div>
              )
            })}
            {login === 'failed' && (
              <p role="alert">
                Sign-in expired or failed. Check that localhost:1455 is available and try again.
              </p>
            )}
            <h3>Notebook relay</h3>
            {relay?.enabled ? (
              <div className="row between">
                <span>
                  Receiver: {relay.phase}
                  {relay.room ? ` · room ${relay.room}` : ''}
                  {relay.phase === 'conflict'
                    ? ' — another receiver owns this room; Connect takes over the room (it can claim it back on its next interaction)'
                    : ''}
                </span>
                {relay.phase === 'polling' ? (
                  <button
                    onClick={async () => {
                      try {
                        await api('relay/stop', {})
                        setRelay({ ...relay, phase: 'stopped' })
                      } catch {
                        setError('Could not stop the relay receiver.')
                      }
                    }}
                  >
                    Disconnect
                  </button>
                ) : (
                  <button
                    onClick={async () => {
                      try {
                        await api('relay/start', { force: true })
                        await new Promise((r) => setTimeout(r, 1200))
                        setRelay((await api('relay/status')) as typeof relay)
                      } catch {
                        setError('Could not start the relay receiver.')
                      }
                    }}
                  >
                    Connect
                  </button>
                )}
              </div>
            ) : (
              <p>
                Off. Set MANTA_RELAY=1 with MANTA_RELAY_URL, MANTA_RELAY_TOKEN and MANTA_RELAY_ROOM, then
                restart.
              </p>
            )}
          </>
        )}

        {tab === 'tutor' && (
          <>
            <h3>Tutor</h3>
            <label>
              Provider
              <select value={choice.provider} onChange={(e) => pick(e.target.value as Provider)}>
                <option value="openai-codex">ChatGPT · Codex</option>
                <option value="openrouter">OpenRouter</option>
              </select>
            </label>
            <label>
              Model
              <ModelPicker
                choice={choice}
                options={catalog[choice.provider]?.models ?? []}
                onChange={(model) => choose({ ...choice, model })}
                ariaLabel="Search and select model"
              />
            </label>
            <label>
              Reasoning effort (when supported)
              <select
                value={choice.effort}
                onChange={(e) => choose({ ...choice, effort: e.target.value as Choice['effort'] })}
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
              </select>
            </label>
            <label className="row checkRow">
              <input
                type="checkbox"
                checked={smoothStream}
                onChange={(e) => {
                  setSmoothStream(e.target.checked)
                  localStorage.setItem('manta-smooth-stream', e.target.checked ? '1' : '0')
                }}
              />
              Smooth streamed replies
            </label>
            <label>
              Study day starts at
              <select
                aria-label="Study day starts at"
                value={studyDayHour}
                onChange={(e) => {
                  const hour = Number(e.target.value)
                  setStudyDayHour(hour)
                  void api('settings', { studyDayStartHour: hour }).catch(() => setError('Could not save the study day start.'))
                }}
              >
                {Array.from({ length: 24 }, (_, h) => (
                  <option key={h} value={h}>
                    {String(h).padStart(2, '0')}:00
                  </option>
                ))}
              </select>
            </label>
            <p>
              Uses your selected provider for typed messages once configured. Account limits apply.
              Credentials stay on this computer.
            </p>
          </>
        )}

        {tab === 'models' && (
          <>
            <h3>Models by role</h3>
            <p className="roleHelp">
              Each role uses the Tutor default unless overridden. Planner inherits Orchestrator with
              high reasoning effort by default. Unavailable overrides fall back to the Tutor default.
            </p>
            <div className="roleSettings">
              {modelRoles.map((role) => {
                const label = modelRoleLabels[role]
                const override = roleOverrides[role]
                const roleOptions = override
                  ? catalog[override.provider]?.models ?? []
                  : []
                const unavailable = !!override && !isChoiceAvailable(override, catalog)
                return (
                  <div className="roleSetting" key={role}>
                    <label className="roleToggle">
                      <input
                        type="checkbox"
                        aria-label={`Custom model for ${label}`}
                        checked={!!override}
                        onChange={(e) => {
                          if (!e.target.checked) {
                            onRoleChange(role, null)
                            return
                          }
                          const options = catalog[choice.provider]?.models ?? []
                          const model =
                            choice.model && options.includes(choice.model)
                              ? choice.model
                              : defaultModel(choice.provider, options)
                          onRoleChange(role, { ...choice, model })
                        }}
                      />
                      <strong>{label}</strong>
                    </label>
                    {override ? (
                      <>
                        <div className="roleModelRow">
                          <select
                            aria-label={`${label} provider`}
                            value={override.provider}
                            onChange={(e) => {
                              const provider = e.target.value as Provider
                              onRoleChange(role, {
                                ...override,
                                provider,
                                model: defaultModel(provider, catalog[provider]?.models ?? []),
                              })
                            }}
                          >
                            {providers.map((p) => (
                              <option key={p} value={p}>
                                {p === 'openrouter' ? 'OpenRouter' : 'ChatGPT · Codex'}
                              </option>
                            ))}
                          </select>
                          <ModelPicker
                            choice={override}
                            options={roleOptions}
                            onChange={(model) => onRoleChange(role, { ...override, model })}
                            ariaLabel={`${label} model`}
                          />
                          <select
                            aria-label={`${label} reasoning effort`}
                            value={override.effort}
                            onChange={(e) =>
                              onRoleChange(role, { ...override, effort: e.target.value as Choice['effort'] })
                            }
                          >
                            <option value="low">Low</option>
                            <option value="medium">Medium</option>
                            <option value="high">High</option>
                          </select>
                        </div>
                        {unavailable && (
                          <p className="roleWarning" role="status">
                            Unavailable or disconnected — using the Tutor default.
                          </p>
                        )}
                      </>
                    ) : (
                      <span className="roleInherit">
                        {role === 'planner'
                          ? 'Inherits Orchestrator at high effort'
                          : role === 'curriculum'
                            ? 'Build course, map skills and analyze materials · using Tutor default'
                            : 'Using Tutor default'}
                      </span>
                    )}
                  </div>
                )
              })}
            </div>
          </>
        )}

        {tab === 'appearance' && (
          <>
            <h3>Theme</h3>
            <p className="themeHelp">Applies to the whole workspace and is remembered on this computer.</p>
            <div className="themeGrid" role="group" aria-label="Theme">
              {themes.map((theme) => (
                <button
                  key={theme.id}
                  type="button"
                  className="themeOption"
                  aria-label={`Use ${theme.label} theme`}
                  aria-pressed={themeId === theme.id}
                  onClick={() => selectTheme(theme.id)}
                >
                  <span className="themeSwatch" style={{ background: theme.preview.main }}>
                    <span className="themeSwatchSide" style={{ background: theme.preview.side }} />
                    <span className="themeSwatchBody">
                      <span className="themeSwatchLine" style={{ background: theme.preview.text }} />
                      <span
                        className="themeSwatchLine subtle"
                        style={{ background: theme.preview.raised, border: `1px solid ${theme.preview.text}33` }}
                      />
                      <span className="themeSwatchBubble" style={{ background: theme.preview.bubble }} />
                      <span className="themeSwatchAccent" style={{ background: theme.preview.accent }} />
                    </span>
                  </span>
                  <span className="themeOptionMeta">
                    <strong>{theme.label}</strong>
                    {themeId === theme.id && <span className="themeCheck" aria-hidden>✓</span>}
                  </span>
                  <small>{theme.description}</small>
                </button>
              ))}
            </div>
            <h3>Documents</h3>
            <label className="row checkRow">
              <input
                type="checkbox"
                checked={darkPages}
                onChange={(e) => {
                  setDarkPages(e.target.checked)
                  localStorage.setItem('manta-dark-pages', e.target.checked ? '1' : '0')
                  window.dispatchEvent(new Event('manta-dark-pages'))
                }}
              />
              Dark notebook pages (attachments and document viewer)
            </label>
          </>
        )}

        {tab === 'data' && (
          <>
            <h3>Study data</h3>
            <p>Export saves a JSON archive of sessions, cards, evidence and assignments on this computer.</p>
            <div className="row">
              <button
                onClick={async () => {
                  try {
                    const res = await fetch('/api/export', { headers: { 'x-manta': '1' } })
                    if (!res.ok) throw Error()
                    const blob = await res.blob()
                    const url = URL.createObjectURL(blob)
                    const a = document.createElement('a')
                    a.href = url
                    a.download = 'manta-study-export.json'
                    a.click()
                    URL.revokeObjectURL(url)
                  } catch {
                    setError('Export failed. Try again.')
                  }
                }}
              >
                Export study data
              </button>
              <label className="file">
                Import study data
                <input
                  type="file"
                  accept="application/json,.json"
                  onChange={async (e) => {
                    const file = e.target.files?.[0]
                    if (!file) return
                    try {
                      const parsed = JSON.parse(await file.text())
                      await api('import', parsed)
                      location.reload()
                    } catch {
                      setError('Import failed. Choose a Manta export file.')
                    }
                  }}
                />
              </label>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
