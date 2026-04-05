/**
 * @format
 */

import 'react-native';

// Note: import explicitly to use the types shipped with jest.
import {expect, it, jest} from '@jest/globals';

jest.mock(
  '@react-native-async-storage/async-storage',
  () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

jest.mock('@react-native-clipboard/clipboard', () => ({
  setString: () => {},
}));

jest.mock(
  'whisper.rn',
  () => ({
    initWhisper: async () => ({
      transcribeRealtime: async () => ({
        stop: async () => {},
        subscribe: () => {},
      }),
      release: () => {},
    }),
  }),
  {virtual: true},
);

jest.mock('../assets/ggml-tiny-q5_1.bin', () => 'mock-model-file', {virtual: true});

import App from '../App';

// Note: test renderer must be required after react-native.
it('exports app component', () => {
  expect(App).toBeTruthy();
});
