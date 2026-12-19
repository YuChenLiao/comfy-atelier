export interface DetectedImageType {
  mime: string
  ext: '.png' | '.jpg' | '.webp' | '.gif' | '.bmp' | '.avif'
}

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  return bytes.length >= signature.length && signature.every((value, index) => bytes[index] === value)
}

/**
 * Identify image uploads from their bytes rather than trusting the filename or
 * client-supplied MIME type.
 */
export function detectImageType(bytes: Uint8Array): DetectedImageType | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { mime: 'image/png', ext: '.png' }
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
    return { mime: 'image/jpeg', ext: '.jpg' }
  }
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || startsWith(bytes, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])) {
    return { mime: 'image/gif', ext: '.gif' }
  }
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes.subarray(8), [0x57, 0x45, 0x42, 0x50])) {
    return { mime: 'image/webp', ext: '.webp' }
  }
  if (startsWith(bytes, [0x42, 0x4d])) {
    return { mime: 'image/bmp', ext: '.bmp' }
  }
  if (startsWith(bytes.subarray(4), [0x66, 0x74, 0x79, 0x70])) {
    const brand = Buffer.from(bytes.subarray(8, 12)).toString('ascii')
    if (brand === 'avif' || brand === 'avis') {
      return { mime: 'image/avif', ext: '.avif' }
    }
  }
  return null
}
