import { describe, expect, it } from 'vitest';
import { boundedFieldHeight, tabCycleIndex } from './modal-density';

describe('bounded modal field growth', () => {
  it('keeps empty and short fields at a readable minimum', () => {
    expect(boundedFieldHeight(0, 54, 844)).toBe(54);
    expect(boundedFieldHeight(40, 54, 844)).toBe(54);
  });
  it('grows with the content before the viewport cap', () => {
    expect(boundedFieldHeight(112, 54, 844)).toBe(112);
  });
  it('bounds very long content on phone and desktop', () => {
    expect(boundedFieldHeight(2000, 54, 844)).toBe(192);
    expect(boundedFieldHeight(2000, 54, 600)).toBe(144);
  });
  it('does not reduce the minimum on a tiny keyboard-reduced viewport', () => {
    expect(boundedFieldHeight(1000, 54, 180)).toBe(54);
  });
});

describe('modal keyboard focus cycle', () => {
  it('wraps forward from the last control to the first', () => {
    expect(tabCycleIndex(4, 3, false)).toBe(0);
  });
  it('wraps backward from the first control to the last', () => {
    expect(tabCycleIndex(4, 0, true)).toBe(3);
  });
  it('moves focus into the dialog when focus is outside its controls', () => {
    expect(tabCycleIndex(4, -1, false)).toBe(0);
    expect(tabCycleIndex(4, -1, true)).toBe(3);
  });
  it('keeps normal Tab order between controls and handles an empty dialog', () => {
    expect(tabCycleIndex(4, 1, false)).toBeNull();
    expect(tabCycleIndex(0, -1, false)).toBeNull();
  });
});
