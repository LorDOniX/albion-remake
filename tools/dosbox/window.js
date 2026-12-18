// osascript -l JavaScript tools/dosbox/window.js: id, title and bounds (points) of the DOSBox windows on screen.
ObjC.import('CoreGraphics');
ObjC.import('Foundation');
function run() {
  const list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0)));
  return list.filter(w => /dosbox/i.test(w.kCGWindowOwnerName || ''))
    .map(w => [w.kCGWindowNumber, w.kCGWindowName, JSON.stringify(w.kCGWindowBounds)].join(' ')).join('\n') || 'none';
}
