/** Plan 12 S7 (F8): heraldry and flags - the public API. Pure; no editor, React or Pixi imports. */
export * from './types';
export { armsFor, nearestTincture, motifsFor, hash32 } from './generate';
export { blazon, chargePhrase, tinctureName, obeysTinctureRule } from './blazon';
export { armsSvg, flagSvg, armsIdPrefix, chargeSlots, TINCTURE_HEX, type ArmsSvgOptions, type FlagSvgOptions } from './render';
export { contrasts, isMetal, isColour, isFur, isCounterchanged, chargeOnOrdinary, COMPACT_CHARGES } from './rules';
export { CHARGE_INFO } from './chargeInfo';
