import ctypes as c
from ctypes import wintypes as w
import json, sys, pathlib, time, struct, zlib

u = c.windll.user32
u.SetProcessDPIAware()
u.GetWindowTextW.argtypes = [w.HWND, w.LPWSTR, c.c_int]
u.GetWindowRect.argtypes = [w.HWND, c.POINTER(w.RECT)]
u.GetWindowLongW.argtypes = [w.HWND, c.c_int]
u.SetCursorPos.argtypes = [c.c_int, c.c_int]
u.GetWindowThreadProcessId.argtypes = [w.HWND, c.POINTER(w.DWORD)]
windows = []
@c.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
def collect(hwnd, unused):
    pid = w.DWORD()
    u.GetWindowThreadProcessId(hwnd, c.byref(pid))
    title = c.create_unicode_buffer(512)
    u.GetWindowTextW(hwnd, title, 512)
    if pid.value == int(sys.argv[1]) and title.value == 'CodeGhost 桌面精灵':
        windows.append(hwnd)
    return True
u.EnumWindows(collect, 0)
assert len(windows) == 1, windows
hwnd = windows[0]
rect = w.RECT()
u.GetWindowRect(hwnd, c.byref(rect))
style, extended = u.GetWindowLongW(hwnd, -16), u.GetWindowLongW(hwnd, -20)
client = w.RECT()
u.GetClientRect(hwnd, c.byref(client))
origin = w.POINT(0, 0)
u.ClientToScreen(hwnd, c.byref(origin))
# Tao 的自定义非客户区可能保留 WS_CAPTION 标志，以实际客户区边界为准。
print(json.dumps({'style':hex(style & 0xffffffff),'extended':hex(extended & 0xffffffff),'window':[rect.left,rect.top,rect.right,rect.bottom],'clientOrigin':[origin.x,origin.y],'clientSize':[client.right,client.bottom]}), flush=True)
assert origin.y - rect.top <= 2, 'visible native title bar'
assert extended & 0x8, 'not always-on-top'
# 实际鼠标操作：拖动角色中心，确认系统窗口坐标变化；结束后还原光标。
old = w.POINT()
u.GetCursorPos(c.byref(old))
x, y = rect.left + (rect.right - rect.left) // 2, rect.top + (rect.bottom - rect.top) // 2
try:
    u.SetCursorPos(x, y)
    u.mouse_event(0x0002, 0, 0, 0, 0)
    time.sleep(.1)
    for step in range(1, 9):
        u.SetCursorPos(x - step * 12, y - step * 6)
        time.sleep(.08)
finally:
    u.mouse_event(0x0004, 0, 0, 0, 0)
    u.SetCursorPos(old.x, old.y)
changed = w.RECT()
u.GetWindowRect(hwnd, c.byref(changed))
assert changed.left != rect.left or changed.top != rect.top, 'native drag did not move window'
root = pathlib.Path(__file__).resolve().parents[2]
output = root.parent / 'outputs' / 'CodeGhost-desktop-native-composite.png'
# 截取实际桌面合成，而非仅截图 WebView 页面。
u.SetCursorPos(max(0, changed.left - 30), max(0, changed.top - 30))
time.sleep(.4)
g = c.windll.gdi32
u.GetDC.argtypes = [w.HWND]; u.GetDC.restype = w.HDC
u.ReleaseDC.argtypes = [w.HWND, w.HDC]
g.CreateCompatibleDC.argtypes = [w.HDC]; g.CreateCompatibleDC.restype = w.HDC
g.CreateCompatibleBitmap.argtypes = [w.HDC, c.c_int, c.c_int]; g.CreateCompatibleBitmap.restype = w.HBITMAP
g.SelectObject.argtypes = [w.HDC, w.HANDLE]; g.SelectObject.restype = w.HANDLE
g.BitBlt.argtypes = [w.HDC,c.c_int,c.c_int,c.c_int,c.c_int,w.HDC,c.c_int,c.c_int,w.DWORD]
g.GetDIBits.argtypes = [w.HDC,w.HBITMAP,w.UINT,w.UINT,c.c_void_p,c.c_void_p,w.UINT]
g.DeleteObject.argtypes = [w.HANDLE]; g.DeleteDC.argtypes = [w.HDC]
width, height = changed.right - changed.left, changed.bottom - changed.top
screen = u.GetDC(0); mem = g.CreateCompatibleDC(screen); bmp = g.CreateCompatibleBitmap(screen,width,height); prior = g.SelectObject(mem,bmp)
try:
    assert g.BitBlt(mem,0,0,width,height,screen,changed.left,changed.top,0x00CC0020)
    header = c.create_string_buffer(struct.pack('<IiiHHIIiiII',40,width,-height,1,32,0,width*height*4,0,0,0,0))
    pixels = c.create_string_buffer(width*height*4)
    assert g.GetDIBits(mem,bmp,0,height,pixels,header,0) == height
    rows = []
    for y in range(height):
        row = pixels.raw[y*width*4:(y+1)*width*4]; rgb = bytearray(width*3)
        rgb[0::3] = row[2::4]; rgb[1::3] = row[1::4]; rgb[2::3] = row[0::4]
        rows.append(b'\0'+rgb)
    def chunk(t,d): return struct.pack('>I',len(d))+t+d+struct.pack('>I',zlib.crc32(t+d)&0xffffffff)
    output.write_bytes(b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',width,height,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(b''.join(rows)))+chunk(b'IEND',b''))
finally:
    g.SelectObject(mem,prior); g.DeleteObject(bmp); g.DeleteDC(mem); u.ReleaseDC(0,screen); u.SetCursorPos(old.x,old.y)
print(json.dumps({'caption':False, 'alwaysOnTop':True, 'dragMoved':True, 'before':[rect.left,rect.top], 'after':[changed.left,changed.top], 'capture':str(output)}))
