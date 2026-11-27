// Use AsyncStorage's maintained in-memory adapter for native-free Jest runs.
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
const storage = require('@react-native-async-storage/async-storage/jest/async-storage-mock');
const defaults = Object.entries(storage).filter(([, value]) => typeof value === 'function' && value.getMockImplementation)
  .map(([key, value]) => [key, value.getMockImplementation()]);
beforeEach(async () => {
  await require('./services/workoutRecovery').workoutRecoveryStore.idle();
  for (const [key, implementation] of defaults) storage[key].mockImplementation(implementation);
  storage.__INTERNAL_MOCK_STORAGE__ = {};
});
