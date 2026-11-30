import { afterEach, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Landing } from './Landing';
afterEach(cleanup);
it('uses the guided demo as the single exploration entry point', () => {
  render(<MemoryRouter><Routes><Route path="/" element={<Landing/>}/><Route path="/demo" element={<p>Guided walkthrough</p>}/></Routes></MemoryRouter>);
  expect(screen.queryByRole('link',{name:/Try.*video/i})).not.toBeInTheDocument();
  expect(screen.queryByText(/not available here/i)).not.toBeInTheDocument();
  expect(screen.getByRole('link',{name:'Demo'})).toHaveAttribute('href','/demo');
  fireEvent.click(screen.getByRole('button',{name:'Watch the Demo'}));
  expect(screen.getByText('Guided walkthrough')).toBeInTheDocument();
});
