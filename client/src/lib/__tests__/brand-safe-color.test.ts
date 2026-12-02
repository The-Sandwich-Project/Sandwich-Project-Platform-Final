import { describe, it, expect } from '@jest/globals';
import { brandSafeColor, brandSafeTextColor, isOffBrandHue, BRAND_LIGHT_TEAL, BRAND_INK } from '../brand-safe-color';

describe('brandSafeColor', () => {
  it.each(['#8B5CF6', '#9333ea', '#7c3aed', '#a855f7', '#6d28d9', '#dbadff', '#F3E8FF', '#c0f', 'D946EF'])(
    'replaces purple %s with light teal',
    (c) => {
      expect(isOffBrandHue(c)).toBe(true);
      expect(brandSafeColor(c)).toBe(BRAND_LIGHT_TEAL);
    }
  );

  it.each(['#236383', '#47B3CB', '#007E8C', '#FBAD3F', '#A31C41', '#3B82F6', '#EF4444', '#6B7280', '#ffffff', 'red'])(
    'keeps %s',
    (c) => {
      expect(brandSafeColor(c)).toBe(c);
    }
  );

  it('pairs a replaced color with navy text, otherwise keeps the fallback', () => {
    expect(brandSafeTextColor('#8B5CF6', 'white')).toBe(BRAND_INK);
    expect(brandSafeTextColor('#EF4444', 'white')).toBe('white');
    expect(brandSafeTextColor(null, undefined)).toBeUndefined();
  });

  it('passes empty values through', () => {
    expect(brandSafeColor(null)).toBeNull();
    expect(brandSafeColor(undefined)).toBeUndefined();
    expect(brandSafeColor('')).toBe('');
  });
});
