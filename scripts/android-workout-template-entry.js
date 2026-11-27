// Explicit Metro inspector graph; never imported by the app.
if (!globalThis.__DEV__) throw new Error('Workout template verification is development-only');
module.exports = {fixtureGraph: () => [
  require('../services/workoutTemplateService'),
  require('../services/workoutTemplateSchema'),
  require('../services/schema'),
]};
