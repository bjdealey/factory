// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { productName } from '@{{name}}/shared';
import { App } from './App.tsx';

afterEach(cleanup);

test('shows the product name as the page heading', () => {
  render(<App />);
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(productName);
});
