import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, it, expect } from 'vitest';

type Unit = { id: string; translation: { state: string } | null };
type View = { style: { visible: boolean; sentences: number }; display: string; units: Unit[] };
type Playout = {
  choose(view: View, time: number): Unit[];
  displayed(id: string, time: number, chars: number): void;
  due(time: number): boolean;
  focus(): string | null;
};

function setup() {
  const window = {} as { createSubtitlePlayout: () => Playout };
  vm.runInNewContext(readFileSync(new URL('../../public/realtime-subtitles-playout.js', import.meta.url), 'utf8'), { window });
  const play = window.createSubtitlePlayout();
  const view: View = { style: { visible: true, sentences: 2 }, display: 'bilingual', units: [] };
  play.choose(view, 0);
  const feed = (time: number, ...states: string[]) => {
    view.units = states.map((state, i) => ({ id: i ? '1-1.' + i : '1-1', translation: state ? { state } : null }));
    return play.choose(view, time).filter(u => u.translation?.state === 'done').map(u => u.id);
  };
  return { feed, view, play };
}

describe('subtitle window reading order', () => {
  it('holds the later reply, reads contiguous units together, and does not skip the middle of a burst', () => {
    const { feed, play } = setup();
    expect(feed(10, 'running','running','waiting','waiting')).toEqual([]);
    expect(feed(70, 'running','done','running','waiting')).toEqual([]);
    expect(feed(190, 'done','done','done','done')).toEqual(['1-1','1-1.1']);
    play.displayed('1-1',190,10);
    play.displayed('1-1.1',190,10);
    expect(play.due(1000)).toBe(false);
    expect(play.due(1500)).toBe(true);
    expect(feed(1500, 'done','done','done','done')).toEqual(['1-1.2','1-1.3']);
    expect(play.focus()).toBe('1-1.2');
  });
  it('does not retire a line which was hidden by the size of the window', () => {
    const { feed, play } = setup();
    feed(5,'done','done','done');
    play.displayed('1-1',5,3);
    expect(feed(1500,'done','done','done')).toEqual(['1-1.1','1-1.2']);
    expect(play.focus()).toBe('1-1.1');
  });
  it('bounds head-of-line waiting and never flashes a superseded reply backwards', () => {
    const { feed, view } = setup();
    view.style.sentences=1;
    expect(feed(10,'running','done')).toEqual([]);
    expect(feed(4070,'running','done')).toEqual(['1-1.1']);
    expect(feed(4120,'done','done')).toEqual(['1-1.1']);
    view.display = 'source';
    feed(4400,'done','done');
    view.display = 'target';
    expect(feed(4800,'done','done')).toEqual(['1-1.1']);
  });
  it('retains two live speakers and discards scheduling when the source is cleared', () => {
    const { feed, view, play } = setup();
    view.units = [{ id:'1-1', translation:null },{ id:'2-1', translation:null }];
    expect(play.choose(view, 2)).toHaveLength(2);
    expect(feed(3,'done','done')).toHaveLength(2);
    expect(feed(4)).toEqual([]);
    expect(play.focus()).toBeNull();
  });
});
