import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepareDocument } from '../src/document';
import { layoutDocument } from '../src/layout';
import { renderScene } from '../src/render';

/** Холст, который, как браузер, бросает исключение при drawImage с пустого холста. */
function fakeCtx(width: number, height: number) {
  let copies = 0;
  const own: Record<string, unknown> = {
    canvas: { width, height },
    filter: 'none',
    globalAlpha: 1,
    drawImage: (src: { width: number; height: number }) => {
      if (!src.width || !src.height) throw new Error('InvalidStateError');
      copies++;
    },
  };
  const ctx = new Proxy(own, { get: (t, p) => (p in t ? t[p as string] : () => undefined) });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, copies: () => copies };
}

class FakePath2D {
  rect() {}
  roundRect() {}
  addPath() {}
  moveTo() {}
  lineTo() {}
  arcTo() {}
  closePath() {}
}

test('размытие фона: на пустом холсте пропускается, на обычном рисуется', () => {
  const g = globalThis as { Path2D?: unknown };
  const before = g.Path2D;
  g.Path2D = FakePath2D;
  try {
    const doc = prepareDocument({
      children: [{ type: 'frame', id: 'a', x: 0, y: 0, width: 100, height: 100, effect: { type: 'background_blur', radius: 8 } }],
    } as never);
    layoutDocument(doc, { measurer: { width: () => 0, metrics: () => ({ asc: 8, desc: 2 }) } });
    const draw = (ctx: CanvasRenderingContext2D, side: number) =>
      renderScene(ctx, doc, { camera: { x: 0, y: 0, zoom: 1 }, width: side, height: side, pixelRatio: 1, resources: {} } as never);

    const empty = fakeCtx(0, 0);
    assert.doesNotThrow(() => draw(empty.ctx, 0));
    const normal = fakeCtx(200, 200);
    draw(normal.ctx, 200);
    assert.equal(normal.copies(), 1);
  } finally {
    g.Path2D = before;
  }
});
