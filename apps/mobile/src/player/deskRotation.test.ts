import { expect, it } from 'vitest';
import { deskRotation } from './deskRotation';

it('turns the stage both ways, holding its previous direction when laid down or between orientations', () => {
  expect(deskRotation(9.8, 0)).toBe(-90);
  expect(deskRotation(-8.3, 2)).toBe(90);
  expect(deskRotation(2, -7.5)).toBe(0);
  expect(deskRotation(0, 0)).toBeNull();
  expect(deskRotation(6.5, 6.7)).toBeNull();
  expect(deskRotation(2.5, 0.1)).toBeNull();
});
