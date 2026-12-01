// Loaded explicitly by the Metro diagnostic runner; never imported by the app.
if (!globalThis.__DEV__) throw new Error('Committed-save verification is development-only');
module.exports = {
  renderer: require('react-test-renderer'),
  // Metro includes fresh factories; the runner never executes this function.
  fixtureGraph: () => [
    require('../services/workoutService'),
    require('../context/workoutContext'),
    require('../context/WorkoutSessionContext'),
    require('../features/create-workout/components/createWorkoutButton'),
  ],
};
