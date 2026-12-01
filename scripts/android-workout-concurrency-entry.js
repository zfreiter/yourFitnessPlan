// Requested explicitly by the inspector runner; never imported by application code.
if (!globalThis.__DEV__) throw new Error('Workout concurrency verification is development-only');
module.exports = {
  renderer: require('react-test-renderer'),
  fixtureGraph: () => [
    require('../services/workoutService'),
    require('../context/workoutContext'),
    require('../context/WorkoutSessionContext'),
    require('../utils/workoutBaseline'),
  ],
};
