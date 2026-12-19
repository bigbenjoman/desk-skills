// Every test starts with nothing held: what one test's screens read never draws in the next one's.
import { afterEach } from 'vitest';
import { client, forgetPlaces } from './resources.js';

afterEach(() => { client.clear(); forgetPlaces(); });
