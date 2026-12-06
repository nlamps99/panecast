# Draws the menu bar icon (a terminal window with a prompt) as a 36x36 macOS
# template image: black with alpha, raw RGBA, which src-tauri/src/tray.rs
# embeds. Run: python3 scripts/tray-icon.py src-tauri/src/tray-template.rgba preview.png
import zlib, struct, math, sys
S = 36; SS = 8  # supersampling
def inside(x, y):
    # x, y in icon pixels (float). Rounded rectangle outline + chevron + underscore.
    def rrect(x, y, x0, y0, x1, y1, r):
        cx = min(max(x, x0 + r), x1 - r); cy = min(max(y, y0 + r), y1 - r)
        return (x - cx) ** 2 + (y - cy) ** 2 <= r * r if (x < x0 + r or x > x1 - r) and (y < y0 + r or y > y1 - r) else (x0 <= x <= x1 and y0 <= y <= y1)
    outer = rrect(x, y, 2, 5, 34, 31, 6)
    inner = rrect(x, y, 5, 8, 31, 28, 3.5)
    if outer and not inner: return True
    # chevron ">" from (10,12) to (16,18) to (10,24), stroke width 3
    def seg(px, py, ax, ay, bx, by, w):
        dx, dy = bx - ax, by - ay
        t = max(0, min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
        qx, qy = ax + t * dx, ay + t * dy
        return (px - qx) ** 2 + (py - qy) ** 2 <= (w / 2) ** 2
    if seg(x, y, 10.5, 12.5, 16, 18, 3) or seg(x, y, 16, 18, 10.5, 23.5, 3): return True
    # underscore
    if 19 <= x <= 26 and 22.5 <= y <= 25.5: return True
    return False
rgba = bytearray()
for py in range(S):
    for px in range(S):
        n = sum(inside(px + (i + 0.5) / SS, py + (j + 0.5) / SS) for i in range(SS) for j in range(SS))
        a = round(255 * n / (SS * SS))
        rgba += bytes([0, 0, 0, a])
open(sys.argv[1], 'wb').write(rgba)
# preview PNG at 4x, black on light grey
P = 4
rows = b''
for py in range(S * P):
    row = b'\x00'
    for px in range(S * P):
        a = rgba[((py // P) * S + (px // P)) * 4 + 3] / 255
        v = round(235 * (1 - a))
        row += bytes([v, v, v])
    rows += row
def chunk(t, d): return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', S * P, S * P, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(rows)) + chunk(b'IEND', b'')
open(sys.argv[2], 'wb').write(png)
