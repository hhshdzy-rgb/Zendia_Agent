import express, { Router } from 'express'
import type { Hub } from './hub.js'
import { getWeather, parseCity, searchCities, setCity, type City } from './weather.js'

// HTTP endpoints from the architecture's PWA<->server contract.
// /now and the city ones are real; /taste and /plan/today return placeholder
// data until their implementations land.

export function buildApiRouter(hub: Hub): Router {
  const router = Router()

  router.get('/cities', async (req, res) => {
    const name = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 60) : ''
    if (!name) return void res.json({ cities: [] })
    try {
      res.json({ cities: await searchCities(name) })
    } catch (err) {
      console.warn('[api] city search failed:', (err as Error).message)
      res.status(502).json({ error: 'city search failed' })
    }
  })

  const useCity = async (city: City | null) => {
    setCity(city)
    hub.setWeather(await getWeather())
  }

  // PUT and DELETE make a browser ask first, so other sites cannot send them.
  router.put('/city', express.json({ limit: '1kb' }), async (req, res) => {
    const city = parseCity(req.body)
    if (!city) return void res.status(400).json({ error: 'not a city' })
    await useCity(city)
    res.json({ ok: true })
  })

  router.delete('/city', async (_req, res) => {
    await useCity(null)
    res.json({ ok: true })
  })

  router.get('/now', (_req, res) => {
    const snapshot = hub.snapshot()
    res.json(snapshot)
  })

  router.get('/taste', (_req, res) => {
    res.json({
      summary: 'placeholder — read from user/taste.md once CONTEXT.JS lands',
      moods: [],
      genres: [],
    })
  })

  router.get('/plan/today', (_req, res) => {
    res.json({
      date: new Date().toISOString().slice(0, 10),
      slots: [],
      note: 'placeholder — SCHEDULER.JS will fill this',
    })
  })

  return router
}
