import 'dotenv/config'
import { settingsRepo } from './db.js'

// Pulls current conditions from Open-Meteo (no API key, free, global
// coverage incl. mainland China). Returns a short string ready to drop
// into the DJ context block: "Boston — overcast, 10°C".
//
// Where the listener is, in order:
//   1. The city they chose in the page (kept in the database)
//   2. WEATHER_LAT + WEATHER_LON env vars
//   3. IP geolocation of this computer (ipapi.co)
//   4. Give up; getWeather() returns undefined and the context block
//      silently omits the weather line.
//
// 10-minute weather cache. Auto-detect runs lazily on the first getWeather()
// call so server boot stays fast; a success is kept for the process lifetime,
// a failure is tried again after a while.

const WEATHER_TTL_MS = 10 * 60 * 1000
const LOCATE_RETRY_MS = 10 * 60 * 1000
const FETCH_TIMEOUT_MS = 10_000
const CITY_SETTING = 'city'

const ENV_LAT = parseLatLon(process.env.WEATHER_LAT)
const ENV_LON = parseLatLon(process.env.WEATHER_LON)
const ENV_PLACE = process.env.WEATHER_PLACE?.trim() || ''

export type WeatherSnapshot = {
  text: string  // formatted "Boston — overcast, 10°C" — used by both DJ prompt and UI
  place: string // city label, may be empty
  tempC: number
  code: number  // WMO weather code, used by the client to pick an icon
  chosen: boolean // the listener picked this city, so it is not auto-detected
}

export type City = { lat: number; lon: number; place: string }
/** A search hit: `region` and `country` tell towns of one name apart. */
export type CityMatch = City & { region: string; country: string }

type Coords = City & { chosen: boolean }
type Cached = { snapshot: WeatherSnapshot; at: string; fetchedAt: number }

let weatherCache: Cached | null = null
let located: Promise<Coords | null> | null = null
let locateFailedAt = 0
// Goes up when the city changes, so a slower, older request is not believed.
let cityChanges = 0

function parseLatLon(raw: string | undefined): number | null {
  if (!raw) return null
  const n = Number(raw.trim())
  return Number.isFinite(n) ? n : null
}

/** Null if the value does not describe a place on the map. */
export function parseCity(value: unknown): City | null {
  if (!value || typeof value !== 'object') return null
  const { lat, lon, place } = value as Record<string, unknown>
  if (typeof lat !== 'number' || !(Math.abs(lat) <= 90)) return null
  if (typeof lon !== 'number' || !(Math.abs(lon) <= 180)) return null
  if (typeof place !== 'string' || !place.trim()) return null
  return { lat, lon, place: place.trim().slice(0, 60) }
}

function chosenCity(): City | null {
  try {
    return parseCity(JSON.parse(settingsRepo.get(CITY_SETTING) || 'null'))
  } catch {
    return null
  }
}

/** Remembers the listener's city; null goes back to finding it automatically. */
export function setCity(city: City | null): void {
  settingsRepo.set(CITY_SETTING, city ? JSON.stringify(city) : '')
  cityChanges++
}

function resolveCoords(): Promise<Coords | null> {
  const city = chosenCity()
  if (city) return Promise.resolve({ ...city, chosen: true })
  if (ENV_LAT !== null && ENV_LON !== null) {
    return Promise.resolve({ lat: ENV_LAT, lon: ENV_LON, place: ENV_PLACE, chosen: false })
  }
  if (!located && Date.now() - locateFailedAt >= LOCATE_RETRY_MS) {
    located = autoLocate().then((coords) => {
      if (!coords) {
        located = null
        locateFailedAt = Date.now()
      }
      return coords
    })
  }
  return located ?? Promise.resolve(null)
}

async function autoLocate(): Promise<Coords | null> {
  try {
    // With no address given, ipapi answers for whoever is asking.
    const geo = await fetchJson<{ latitude?: number; longitude?: number; city?: string }>(
      'https://ipapi.co/json/',
    )
    if (!geo || typeof geo.latitude !== 'number' || typeof geo.longitude !== 'number') {
      console.warn('[weather] auto-locate: ipapi response missing lat/lon')
      return null
    }
    const place = typeof geo.city === 'string' ? geo.city : ''
    console.log(
      `[weather] auto-located via IP -> ${place || '(no city)'} ` +
        `(${geo.latitude.toFixed(2)}, ${geo.longitude.toFixed(2)})`,
    )
    return { lat: geo.latitude, lon: geo.longitude, place, chosen: false }
  } catch (err) {
    console.warn(`[weather] auto-locate failed: ${(err as Error).message}`)
    return null
  }
}

/** Cities by name, in Chinese or otherwise. Throws if the search fails. */
export async function searchCities(name: string): Promise<CityMatch[]> {
  // Names come back in the script they were typed in.
  const language = /[\u3400-\u9fff]/.test(name) ? 'zh' : 'en'
  const data = await fetchJson<{ results?: Array<Record<string, unknown>> }>(
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}` +
      `&count=8&language=${language}&format=json`,
  )
  if (!data) throw new Error('city search failed')
  const text = (x: unknown) => (typeof x === 'string' ? x : '')
  return (data.results ?? []).flatMap((r) => {
    const city = parseCity({ lat: r.latitude, lon: r.longitude, place: r.name })
    return city ? [{ ...city, region: text(r.admin1), country: text(r.country) }] : []
  })
}

export async function getWeather(): Promise<WeatherSnapshot | undefined> {
  const change = cityChanges
  const coords = await resolveCoords()
  if (change !== cityChanges) return getWeather()
  if (!coords) return undefined
  const at = `${coords.lat},${coords.lon},${coords.chosen}`
  // Only ever fall back on what was fetched for this same place.
  const cached = weatherCache?.at === at ? weatherCache : null
  if (cached && Date.now() - cached.fetchedAt < WEATHER_TTL_MS) return cached.snapshot

  const url =
    `https://api.open-meteo.com/v1/forecast` +
    `?latitude=${coords.lat}&longitude=${coords.lon}` +
    `&current=temperature_2m,weather_code,wind_speed_10m`

  try {
    const data = await fetchJson<{
      current?: {
        temperature_2m?: number
        weather_code?: number
        wind_speed_10m?: number
      }
    }>(url)
    if (change !== cityChanges) return getWeather()
    const tempC = data?.current?.temperature_2m
    const code = data?.current?.weather_code
    if (typeof tempC !== 'number' || typeof code !== 'number') {
      console.warn('[weather] unexpected payload shape; reusing cache if any')
      return cached?.snapshot
    }
    const snapshot: WeatherSnapshot = {
      text: formatText(code, tempC, coords.place),
      place: coords.place,
      tempC,
      code,
      chosen: coords.chosen,
    }
    weatherCache = { snapshot, at, fetchedAt: Date.now() }
    return snapshot
  } catch (err) {
    console.warn(`[weather] fetch failed: ${(err as Error).message}; reusing cache if any`)
    return cached?.snapshot
  }
}

function formatText(code: number, tempC: number, place: string): string {
  const desc = describeWmo(code)
  const t = `${Math.round(tempC)}°C`
  return place ? `${place} — ${desc}, ${t}` : `${desc}, ${t}`
}

async function fetchJson<T>(url: string): Promise<T | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    // ipapi.co turns away Node's default User-Agent with a 429.
    const headers = { 'User-Agent': 'zendia' }
    const res = await fetch(url, { signal: controller.signal, headers })
    if (!res.ok) {
      console.warn(`[weather] HTTP ${res.status} from ${url}`)
      return null
    }
    return (await res.json()) as T
  } finally {
    clearTimeout(timer)
  }
}

// Open-Meteo uses standard WMO weather interpretation codes.
// https://open-meteo.com/en/docs#weathervariables
function describeWmo(code: number): string {
  if (code === 0) return 'clear sky'
  if (code === 1) return 'mainly clear'
  if (code === 2) return 'partly cloudy'
  if (code === 3) return 'overcast'
  if (code === 45 || code === 48) return 'fog'
  if (code >= 51 && code <= 57) return 'drizzle'
  if (code >= 61 && code <= 67) return 'rain'
  if (code >= 71 && code <= 77) return 'snow'
  if (code >= 80 && code <= 82) return 'rain showers'
  if (code >= 85 && code <= 86) return 'snow showers'
  if (code === 95) return 'thunderstorm'
  if (code === 96 || code === 99) return 'thunderstorm with hail'
  return 'unknown weather'
}
