import { app, nativeImage, net } from 'electron'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export interface ResolvedFavicon {
  dataUrl: string
  scale: number
  offsetX: number
  offsetY: number
  filePath?: string
}

const faviconCache = new Map<string, ResolvedFavicon | null>()

function ensureFaviconTempDir(): string {
  const dir = path.join(app.getPath('temp'), 'socialhub-favicons')
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true })
  }
  return dir
}

export function writeTempIconPng(key: string, pngBuffer: Buffer): string | undefined {
  try {
    const dir = ensureFaviconTempDir()
    const hash = createHash('sha1').update(key).digest('hex')
    const filePath = path.join(dir, `${hash}.png`)
    if (!fs.existsSync(filePath)) {
      fs.writeFileSync(filePath, pngBuffer)
    }
    return filePath
  } catch {
    return undefined
  }
}

export async function resolveFaviconForUrl(rawUrl: string): Promise<ResolvedFavicon | null> {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null
  let origin: string
  try {
    const parsed = new URL(rawUrl.trim())
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    origin = parsed.origin
  } catch {
    return null
  }
  if (faviconCache.has(origin)) {
    return faviconCache.get(origin) ?? null
  }
  const candidates = [
    `https://www.google.com/s2/favicons?domain_url=${encodeURIComponent(origin)}&sz=128`,
    `${origin}/favicon.ico`
  ]
  for (const candidateUrl of candidates) {
    try {
      const res = await net.fetch(candidateUrl)
      if (!res.ok) continue
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.length === 0) continue
      const img = nativeImage.createFromBuffer(buf)
      if (img.isEmpty()) continue
      const { width: w, height: h } = img.getSize()
      if (w <= 0 || h <= 0) continue

      const bitmap = img.toBitmap()
      const pixelAt = (px: number, py: number) => {
        const idx = (py * w + px) * 4
        return { b: bitmap[idx], g: bitmap[idx + 1], r: bitmap[idx + 2], a: bitmap[idx + 3] }
      }
      const corners = [pixelAt(0, 0), pixelAt(w - 1, 0), pixelAt(0, h - 1), pixelAt(w - 1, h - 1)]
      const hasWhiteBg = corners.every((c) => c.a > 240 && c.r >= 245 && c.g >= 245 && c.b >= 245)

      let minX = w
      let minY = h
      let maxX = -1
      let maxY = -1
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const { r, g, b, a } = pixelAt(x, y)
          if (a <= 16) continue
          if (hasWhiteBg && r >= 245 && g >= 245 && b >= 245) continue
          if (x < minX) minX = x
          if (x > maxX) maxX = x
          if (y < minY) minY = y
          if (y > maxY) maxY = y
        }
      }

      let scale = 1
      let offsetX = 0
      let offsetY = 0
      if (maxX >= minX && maxY >= minY) {
        const bw = maxX - minX + 1
        const bh = maxY - minY + 1
        const fillRatio = Math.max(bw / w, bh / h)
        if (fillRatio > 0.05) {
          scale = Number(Math.min(1.85, Math.max(1, 0.9 / fillRatio)).toFixed(2))
          const centerX = (minX + maxX) / 2
          const centerY = (minY + maxY) / 2
          offsetX = Number((((w / 2 - centerX) / w) * 24).toFixed(2))
          offsetY = Number((((h / 2 - centerY) / h) * 24).toFixed(2))
        }
      }

      const filePath = writeTempIconPng(origin, img.toPNG())
      const resolved: ResolvedFavicon = { dataUrl: img.toDataURL(), scale, offsetX, offsetY, filePath }
      faviconCache.set(origin, resolved)
      return resolved
    } catch {
      // try next candidate
    }
  }
  faviconCache.set(origin, null)
  return null
}

export async function resolveImageToTempFile(rawIconUrl?: string): Promise<string | undefined> {
  if (!rawIconUrl || typeof rawIconUrl !== 'string') return undefined
  const trimmed = rawIconUrl.trim()
  if (!trimmed) return undefined
  try {
    if (trimmed.startsWith('data:image/')) {
      const img = nativeImage.createFromDataURL(trimmed)
      if (img.isEmpty()) return undefined
      return writeTempIconPng(trimmed.slice(0, 256) + trimmed.length, img.toPNG())
    }
    if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
      const res = await net.fetch(trimmed)
      if (!res.ok) return undefined
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.length === 0) return undefined
      const img = nativeImage.createFromBuffer(buf)
      if (img.isEmpty()) return undefined
      return writeTempIconPng(trimmed, img.toPNG())
    }
  } catch {
    return undefined
  }
  return undefined
}
