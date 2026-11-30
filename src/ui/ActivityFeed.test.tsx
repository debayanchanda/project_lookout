import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AlertDoc, NoteDoc } from '@contract/types';
import { ActivityFeed } from './ActivityFeed';
afterEach(cleanup);
const note = { detectedAt:1000,untilAt:2000,activity:'Walking',posture:'standing',concern:'none',summary:'Walking through the room.',source:'on_device' } as NoteDoc;
const alert = { id:'fall',detectedAt:3000,type:'fall',severity:'urgent',status:'open',title:'Possible fall',contextLine:'Person on the floor',route:{steps:[{task:'fall_check',route:'in_cloud',at:3000}]},hasImage:false,escalationLevel:0 } as AlertDoc & {id:string};
describe('activity views', () => {
  it('shows real notes and alerts newest first and opens an alert from Timeline', () => {
    const open=vi.fn();
    render(<ActivityFeed events={[]} entries={[]} notes={[note]} alerts={[alert]} onOpenAlert={open} timeLabel={at=>`Clip ${at/1000}s`}/>);
    expect(screen.getByRole('tab',{name:'Timeline'})).toHaveAttribute('aria-selected','true');
    const items=within(screen.getByRole('tabpanel')).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('Possible fall');
    expect(items[1]).toHaveTextContent('Walking');
    expect(items[1]).toHaveTextContent('Clip 1s');
    fireEvent.click(screen.getByRole('button',{name:/details/i}));
    expect(open).toHaveBeenCalledWith(alert);
  });
  it('separates model activity from the notes timeline and shows route icons', () => {
    render(<ActivityFeed events={[]} entries={[{id:'local',task:'zone_suggestion',route:'on_device',at:2000,ok:true},{id:'cloud',task:'zone_suggestion',route:'in_cloud',at:3000,ok:true}]} technicalDetails={<p>Technical trace</p>}/>);
    expect(screen.getByText(/No notes or alerts yet/)).toBeInTheDocument();
    expect(screen.queryByText('Cloud review completed')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab',{name:'System activity'}));
    const panel=screen.getByRole('tabpanel');
    expect(panel).toHaveTextContent('Cloud review completed');
    expect(panel).toHaveTextContent('On-device review completed');
    expect(panel.querySelector('svg.lucide-cloud')).not.toBeNull();
    expect(panel.querySelector('svg.lucide-cpu')).not.toBeNull();
    expect(panel).toHaveTextContent('Technical trace');
    fireEvent.keyDown(screen.getByRole('tab',{name:'System activity'}),{key:'ArrowLeft'});
    expect(screen.getByRole('tab',{name:'Timeline'})).toHaveFocus();
  });
});
