# Samples one pixel of the Herdr window every 2 ms on an X display and prints
# "<ms epoch> <red> <green>" whenever it changes. usage: sample.py <seconds>
import sys, time
from Xlib import X, display

d = display.Display()
def find(w):
    if w.get_wm_name() == "Herdr":
        return w
    for c in w.query_tree().children:
        r = find(c)
        if r:
            return r
win = find(d.screen().root)
if win is None:
    sys.exit("no Herdr window")
g = win.get_geometry()
# The view fills the window; the phone screen is centered in it.
x, y = g.width // 2, g.height // 2
old, end = None, time.time() + float(sys.argv[1])
while time.time() < end:
    p = win.get_image(x, y, 1, 1, X.ZPixmap, 0xffffffff).data
    if p != old:
        old = p
        print(int(time.time() * 1000), p[2], p[1], flush=True)
    time.sleep(0.002)
