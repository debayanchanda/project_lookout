import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Zone } from '@contract/types';
import { moveOutline, validOutline, ZoneShapeEditor } from './ZoneShapeEditor';

const zone: Zone = {id:'bed',name:'Bed',type:'bed',points:[[.1,.2],[.6,.2],[.6,.7],[.1,.7]]};
afterEach(cleanup);
describe('area outline editing', () => {
  it('clamps whole-shape movement without distorting its proportions', () => {
    const moved = moveOutline(zone.points, 2, -2);
    expect(moved[0][0]).toBeCloseTo(.5);
    expect(moved[0][1]).toBeCloseTo(0);
    expect(moved[2][0]).toBeCloseTo(1);
    expect(moved[2][1]).toBeCloseTo(.5);
  });
  it('rejects crossed, collapsed, duplicate and out-of-frame outlines', () => {
    expect(validOutline(zone.points)).toBe(true);
    expect(validOutline([[0,0],[1,1],[0,1],[1,0]])).toBe(false);
    expect(validOutline([[0,0],[.2,.2],[.4,.4]])).toBe(false);
    expect(validOutline([[0,0],[0,0],[1,1]])).toBe(false);
    expect(validOutline([[0,0],[2,0],[0,1]])).toBe(false);
  });
  it('keeps adjustments as a draft, supports undo, and saves changed geometry', () => {
    const onSave=vi.fn(), onCancel=vi.fn();
    render(<ZoneShapeEditor zone={zone} image="" onSave={onSave} onCancel={onCancel}/>);
    fireEvent.keyDown(screen.getByRole('button',{name:'Move corner 1'}),{key:'ArrowRight',shiftKey:true});
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'Undo'}));
    fireEvent.keyDown(screen.getByRole('button',{name:'Move corner 1'}),{key:'ArrowDown'});
    fireEvent.click(screen.getByRole('button',{name:'Save adjustments'}));
    const updated = onSave.mock.calls[0][0] as Zone;
    expect(updated.points[0][0]).toBe(.1);
    expect(updated.points[0][1]).toBeCloseTo(.205);
    expect(zone.points[0]).toEqual([.1,.2]);
  });
  it('adds and removes corners and lets the user cancel without saving', () => {
    const onSave=vi.fn(),onCancel=vi.fn();
    render(<ZoneShapeEditor zone={zone} image="" onSave={onSave} onCancel={onCancel}/>);
    fireEvent.click(screen.getByRole('button',{name:'Add corner after 1'}));
    expect(screen.getByRole('button',{name:'Move corner 5'})).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('button',{name:'Move corner 2'}),{key:'Delete'});
    expect(screen.queryByRole('button',{name:'Move corner 5'})).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'Cancel'}));
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onSave).not.toHaveBeenCalled();
  });
});
