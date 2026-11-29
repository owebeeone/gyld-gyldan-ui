import { defineGrip } from '@grythjs/plugin-api';
import type { AtomTapHandle, Grip } from '@owebeeone/grip-react';
import type { ChangeEvent } from 'react';

// These fields use the Grip buffer and send edits through their existing intents.
// There is no atom modifier: in particular, blurring must not publish a stale value.
const NO_TEXT_MODIFIER = defineGrip<AtomTapHandle<never>>('Gyld.TextField.NoModifier');

export function gripTextField<T>(grip: Grip<T>, value: string, change?: (value: string) => void) {
  return {
    grip,
    tapGrip: NO_TEXT_MODIFIER,
    format: () => value,
    parse: () => undefined,
    onChange: change && ((event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => change(event.currentTarget.value)),
  };
}
