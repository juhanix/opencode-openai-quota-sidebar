/** @jsxImportSource @opentui/solid */

import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

import { For, Show, createSignal, onCleanup } from "solid-js"

import type { TuiPlugin, TuiPluginModule } from "@opencode-ai/plugin/tui"

const PLUGIN_ID = "opencode-openai-quota-sidebar"
const REFRESH_INTERVAL_MS = 2 * 60 * 1000
const REQUEST_TIMEOUT_MS = 10_000
const AUTH_PATH = join(homedir(), ".local/share/opencode/auth.json")
const OPENAI_USAGE_URL = "https://chatgpt.com/backend-api/wham/usage"

type Color = any

type Palette = {
  panel: Color
  badge: Color
  border: Color
  text: Color
  muted: Color
  accent: Color
  success: Color
  warning: Color
  error: Color
}

type AuthFile = {
  openai?: {
    type?: string
    access?: string
    expires?: number
  }
}

type AuthLoadResult =
  | {
      state: "ok"
      data: AuthFile
    }
  | {
      state: "missing"
    }
  | {
      state: "error"
      message: string
    }

type StatusTone = "normal" | "muted" | "accent" | "success" | "warning" | "error"

type StatusLine = {
  text: string
  tone?: StatusTone
}

type ProviderCard = {
  id: string
  title: string
  state: "loading" | "ready" | "missing" | "error"
  lines: StatusLine[]
}

type Snapshot = {
  loading: boolean
  updatedAt?: number
  cards: ProviderCard[]
}

type ProviderDefinition = {
  id: string
  title: string
  fetch(auth: AuthLoadResult): Promise<ProviderCard>
}

type OpenAIUsageResponse = {
  plan_type?: string
  rate_limit?: {
    limit_reached?: boolean
    primary_window?: RateLimitWindow | null
    secondary_window?: RateLimitWindow | null
  } | null
}

type RateLimitWindow = {
  used_percent?: number
  limit_window_seconds?: number
  reset_after_seconds?: number
}

type JwtPayload = {
  "https://api.openai.com/profile"?: {
    email?: string
  }
  "https://api.openai.com/auth"?: {
    chatgpt_account_id?: string
  }
}

const providers: ProviderDefinition[] = [
  {
    id: "openai",
    title: "OpenAI",
    fetch: fetchOpenAICard,
  },
]

class SharedStatusController {
  private listeners = new Set<() => void>()
  private timer: ReturnType<typeof setInterval> | undefined
  private inFlight: Promise<void> | undefined
  private snapshot: Snapshot = {
    loading: false,
    cards: providers.map((provider) => loadingCard(provider.id, provider.title)),
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener)
    if (this.listeners.size === 1) {
      void this.ensureFresh()
      this.timer = setInterval(() => {
        void this.refresh()
      }, REFRESH_INTERVAL_MS)
    }

    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size === 0 && this.timer) {
        clearInterval(this.timer)
        this.timer = undefined
      }
    }
  }

  getSnapshot() {
    return this.snapshot
  }

  async ensureFresh() {
    if (!this.snapshot.updatedAt) {
      await this.refresh()
      return
    }

    if (Date.now() - this.snapshot.updatedAt >= REFRESH_INTERVAL_MS) {
      await this.refresh()
    }
  }

  async refresh() {
    if (this.inFlight) {
      await this.inFlight
      return
    }

    this.inFlight = this.runRefresh().finally(() => {
      this.inFlight = undefined
    })

    await this.inFlight
  }

  dispose() {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = undefined
    }
    this.listeners.clear()
  }

  private async runRefresh() {
    const previousCards = this.snapshot.cards
    this.snapshot = {
      ...this.snapshot,
      loading: true,
      cards:
        previousCards.length > 0
          ? previousCards
          : providers.map((provider) => loadingCard(provider.id, provider.title)),
    }
    this.emit()

    const auth = await readAuthFile()
    const cards = await Promise.all(providers.map((provider) => provider.fetch(auth)))

    this.snapshot = {
      loading: false,
      updatedAt: Date.now(),
      cards,
    }
    this.emit()
  }

  private emit() {
    for (const listener of this.listeners) {
      listener()
    }
  }
}

const controller = new SharedStatusController()

function createPalette(theme: Record<string, any>): Palette {
  return {
    panel: theme.backgroundPanel,
    badge: theme.backgroundElement ?? theme.backgroundPanel,
    border: theme.border,
    text: theme.text,
    muted: theme.textMuted,
    accent: theme.primary,
    success: theme.success,
    warning: theme.warning,
    error: theme.error,
  }
}

function line(text: string, tone: StatusTone = "normal"): StatusLine {
  return { text, tone }
}

function loadingCard(id: string, title: string): ProviderCard {
  return {
    id,
    title,
    state: "loading",
    lines: [line("Fetching quota info...", "muted")],
  }
}

function missingCard(id: string, title: string, message: string): ProviderCard {
  return {
    id,
    title,
    state: "missing",
    lines: [line(message, "muted")],
  }
}

function errorCard(id: string, title: string, message: string): ProviderCard {
  return {
    id,
    title,
    state: "error",
    lines: [line(message, "error")],
  }
}

function readyCard(id: string, title: string, lines: StatusLine[]): ProviderCard {
  return {
    id,
    title,
    state: "ready",
    lines,
  }
}

function toneColor(palette: Palette, tone: StatusTone | undefined): Color {
  if (tone === "accent") return palette.accent
  if (tone === "success") return palette.success
  if (tone === "warning") return palette.warning
  if (tone === "error") return palette.error
  if (tone === "muted") return palette.muted
  return palette.text
}

async function readAuthFile(): Promise<AuthLoadResult> {
  try {
    const raw = await readFile(AUTH_PATH, "utf8")
    return {
      state: "ok",
      data: JSON.parse(raw) as AuthFile,
    }
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return { state: "missing" }
    }

    return {
      state: "error",
      message: `Could not read ${AUTH_PATH}: ${formatError(error)}`,
    }
  }
}

async function fetchOpenAICard(auth: AuthLoadResult): Promise<ProviderCard> {
  if (auth.state === "missing") {
    return missingCard("openai", "OpenAI", "No OpenAI auth found in OpenCode.")
  }

  if (auth.state === "error") {
    return errorCard("openai", "OpenAI", auth.message)
  }

  const openai = auth.data.openai
  if (!openai || openai.type !== "oauth" || typeof openai.access !== "string" || !openai.access) {
    return missingCard("openai", "OpenAI", "OpenAI is not connected in OpenCode.")
  }

  if (typeof openai.expires === "number" && openai.expires < Date.now()) {
    return errorCard("openai", "OpenAI", "Stored OpenAI token is expired.")
  }

  try {
    const email = getEmailFromJwt(openai.access)
    const usage = await fetchOpenAIUsage(openai.access)
    return readyCard("openai", formatProviderTitle("OpenAI", email), formatOpenAILines(usage))
  } catch (error) {
    return errorCard("openai", "OpenAI", formatError(error))
  }
}

async function fetchOpenAIUsage(accessToken: string): Promise<OpenAIUsageResponse> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    "User-Agent": `${PLUGIN_ID}/1.0`,
  }

  const accountID = getAccountIdFromJwt(accessToken)
  if (accountID) {
    headers["ChatGPT-Account-Id"] = accountID
  }

  const response = await fetchWithTimeout(OPENAI_USAGE_URL, { headers })
  if (!response.ok) {
    const body = await response.text()
    throw new Error(`OpenAI usage request failed (${response.status}): ${compactText(body)}`)
  }

  return (await response.json()) as OpenAIUsageResponse
}

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)

  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    })
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(`Request timed out after ${Math.round(REQUEST_TIMEOUT_MS / 1000)}s.`)
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

function formatOpenAILines(data: OpenAIUsageResponse): StatusLine[] {
  const lines: StatusLine[] = []
  const plan = prettifyPlan(data.plan_type)
  lines.push(line(`Plan: ${plan}`))

  const primary = data.rate_limit?.primary_window ?? null
  const secondary = data.rate_limit?.secondary_window ?? null

  if (!primary && !secondary) {
    lines.push(line("No rate limit windows returned.", "muted"))
    return lines
  }

  if (primary) {
    lines.push(...formatWindow(primary))
  }

  if (secondary) {
    lines.push(...formatWindow(secondary))
  }

  if (data.rate_limit?.limit_reached) {
    lines.push(line("Limit reached.", "warning"))
  }

  return lines
}

function formatProviderTitle(provider: string, email: string | null): string {
  const masked = maskEmail(email)
  return masked ? `${provider} ${masked}` : provider
}

function maskEmail(email: string | null): string | null {
  if (!email) return null

  const [localPart, domain] = email.split("@")
  if (!localPart || !domain) {
    return `${email.slice(0, 3)}***`
  }

  return `${localPart.slice(0, 3)}***@${domain}`
}

function formatWindow(window: RateLimitWindow): StatusLine[] {
  const remainPercent = clampPercent(100 - asNumber(window.used_percent))
  const lines: StatusLine[] = []
  lines.push(line(`${formatWindowName(window.limit_window_seconds)}, resets in ${formatDuration(window.reset_after_seconds)}`, "muted"))
  lines.push(line(`[${createBar(remainPercent)}] ${remainPercent}% left`, remainPercent > 25 ? "success" : "warning"))
  return lines
}

function formatWindowName(seconds: number | undefined): string {
  const total = asNumber(seconds)
  if (total <= 0) return "unknown window"

  if (total >= 86_400) {
    return `${Math.round(total / 86_400)}d limit`
  }

  return `${Math.round(total / 3_600)}h limit`
}

function formatDuration(seconds: number | undefined): string {
  const total = Math.max(0, Math.floor(asNumber(seconds)))
  const days = Math.floor(total / 86_400)
  const hours = Math.floor((total % 86_400) / 3_600)
  const minutes = Math.floor((total % 3_600) / 60)
  const parts: string[] = []

  if (days > 0) parts.push(`${days}d`)
  if (hours > 0) parts.push(`${hours}h`)
  if (minutes > 0 || parts.length === 0) parts.push(`${minutes}m`)

  return parts.join(" ")
}

function formatTimestamp(timestamp: number | undefined): string {
  if (!timestamp) return "never"
  return new Date(timestamp).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  })
}

function createBar(percent: number, width: number = 16): string {
  const filled = Math.round((percent / 100) * width)
  const empty = width - filled
  return "█".repeat(filled) + "░".repeat(empty)
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)))
}

function asNumber(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0
}

function prettifyPlan(plan: string | undefined): string {
  if (!plan) return "unknown"
  return plan.replace(/[_-]+/g, " ")
}

function compactText(value: string): string {
  return value.replace(/\s+/g, " ").trim().slice(0, 200)
}

function formatError(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && "code" in error
}

function base64UrlDecode(input: string): string {
  const base64 = input.replace(/-/g, "+").replace(/_/g, "/")
  const padding = (4 - (base64.length % 4)) % 4
  return Buffer.from(base64 + "=".repeat(padding), "base64").toString("utf8")
}

function parseJwt(token: string): JwtPayload | null {
  try {
    const parts = token.split(".")
    if (parts.length !== 3) return null
    return JSON.parse(base64UrlDecode(parts[1])) as JwtPayload
  } catch {
    return null
  }
}

function getEmailFromJwt(token: string): string | null {
  return parseJwt(token)?.["https://api.openai.com/profile"]?.email ?? null
}

function getAccountIdFromJwt(token: string): string | null {
  return parseJwt(token)?.["https://api.openai.com/auth"]?.chatgpt_account_id ?? null
}

function SidebarStatus(props: { palette: Palette }) {
  const [snapshot, setSnapshot] = createSignal(controller.getSnapshot())
  const unsubscribe = controller.subscribe(() => {
    setSnapshot(controller.getSnapshot())
  })

  const manualRefresh = () => {
    void controller.refresh()
  }

  onCleanup(unsubscribe)

  return (
    <box
      border
      borderColor={props.palette.border}
      backgroundColor={props.palette.panel}
      position="relative"
      paddingTop={1}
      paddingBottom={2}
      paddingLeft={2}
      paddingRight={2}
      flexDirection="column"
      gap={1}
    >
      <For each={snapshot().cards}>
        {(card) => (
          <box flexDirection="column" gap={1}>
            <text fg={props.palette.text}>
              <b>{card.title}</b>
            </text>
            <For each={card.lines}>
              {(item) => <text fg={toneColor(props.palette, item.tone)}>{item.text}</text>}
            </For>
          </box>
        )}
      </For>

      <Show
        when={snapshot().loading}
        fallback={
          <>
            <box
              position="absolute"
              bottom={0}
              left={2}
              backgroundColor={props.palette.badge}
              paddingLeft={1}
              paddingRight={1}
            >
              <text fg={props.palette.muted}>Updated: {formatTimestamp(snapshot().updatedAt)}</text>
            </box>

            <box
              position="absolute"
              bottom={0}
              right={2}
              backgroundColor={props.palette.badge}
              paddingLeft={1}
              paddingRight={1}
              onMouseUp={manualRefresh}
            >
              <text fg={props.palette.accent}>[R]</text>
            </box>
          </>
        }
      >
        <box
          position="absolute"
          bottom={0}
          left={2}
          backgroundColor={props.palette.badge}
          paddingLeft={1}
          paddingRight={1}
        >
          <text fg={props.palette.muted}>Refreshing...</text>
        </box>
      </Show>
    </box>
  )
}

const tui: TuiPlugin = async (api) => {
  const unregisterCommand = api.command.register(() => [
    {
      title: "Refresh OpenAI quota sidebar",
      value: "plugin.openai-quota-sidebar.refresh",
      description: "Refresh the OpenAI quota sidebar now",
      category: "Plugin",
      enabled: !controller.getSnapshot().loading,
      slash: {
        name: "refresh-openai-quota-sidebar",
        aliases: ["refresh-quota-status"],
      },
      onSelect: () => {
        void controller.refresh()
      },
    },
  ])

  api.slots.register({
    order: 40,
    slots: {
      sidebar_content(ctx) {
        const palette = createPalette(ctx.theme.current as Record<string, any>)
        return <SidebarStatus palette={palette} />
      },
    },
  })

  api.lifecycle.onDispose(() => {
    unregisterCommand()
    controller.dispose()
  })
}

const plugin: TuiPluginModule & { id: string } = {
  id: PLUGIN_ID,
  tui,
}

export default plugin
