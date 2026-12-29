// =====================================================================
// Activity types -> the groups users choose from in Settings.
// =====================================================================
// Strava has 50+ "sport_type" values (Run, TrailRun, WeightTraining, ...).
// Nobody wants 50 checkboxes, so Settings shows six groups, and this file
// maps each Strava type to one group. Any type not listed (Golf, Surfing,
// Badminton, types Strava adds in future...) falls into 'other'.

const CATEGORY_OF = {
  // Runs
  Run: 'run', TrailRun: 'run', VirtualRun: 'run',
  // Rides
  Ride: 'ride', MountainBikeRide: 'ride', GravelRide: 'ride', EBikeRide: 'ride',
  EMountainBikeRide: 'ride', VirtualRide: 'ride', Velomobile: 'ride', Handcycle: 'ride',
  // Walks & hikes
  Walk: 'walk', Hike: 'walk',
  // Swims
  Swim: 'swim',
  // Workouts & gym
  Workout: 'workout', WeightTraining: 'workout', Yoga: 'workout', Pilates: 'workout',
  HighIntensityIntervalTraining: 'workout', Crossfit: 'workout', Elliptical: 'workout',
  StairStepper: 'workout', Rowing: 'workout', VirtualRow: 'workout',
};

const CATEGORIES = ['run', 'ride', 'walk', 'swim', 'workout', 'other'];

// Strava sends sport_type on current activities; very old ones may only
// have the older "type" field, so fall back to that.
function categoryOf(activity) {
  return CATEGORY_OF[activity.sport_type || activity.type] || 'other';
}

module.exports = { CATEGORIES, categoryOf };
