// The leaving archive's format (HH-28): an uncompressed ustar archive, which macOS and Windows 11 open by themselves.
// Each entry is a 512-byte header, the file, and zeros to the next 512 bytes; two empty blocks end it.

const BLOCK = 512

/** The header of one file in the archive. `name` is ASCII and at most 100 bytes, as every name the archive uses is. */
export function tarHeader(name: string, size: number): Uint8Array {
  const header = Buffer.alloc(BLOCK)
  const put = (text: string, at: number) => header.write(text, at, 'latin1')
  put(name, 0)
  put('0000644\0', 100)
  put('0000000\0', 108)
  put('0000000\0', 116)
  put(`${size.toString(8).padStart(11, '0')}\0`, 124)
  put(`${'0'.repeat(11)}\0`, 136)
  // The checksum is summed with its own field as spaces, then written as six octal digits, a NUL and a space.
  put('        ', 148)
  put('0', 156)
  put('ustar\0', 257)
  put('00', 263)
  const sum = header.reduce((total, byte) => total + byte, 0)
  put(`${sum.toString(8).padStart(6, '0')}\0 `, 148)
  return header
}

/** Zeros to the end of a file's last block. */
export const tarPadding = (size: number) => new Uint8Array((BLOCK - (size % BLOCK)) % BLOCK)

/** The two empty blocks that end an archive. */
export const TAR_END = new Uint8Array(2 * BLOCK)
