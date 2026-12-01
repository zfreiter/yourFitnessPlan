# Verify optional exercise sets on Android

Use a development build on a disposable installation with a signed-in test account and a populated exercise catalog.

The offline Android controls run verified step 3 for Strength and Circuit workouts. Each exercise retained its ID after its final set was removed and after a new set was saved. The Circuit exercise retained its group and circuit IDs. The template, remote, and Cardio steps below are additional verification procedures.

1. In **Create Workout**, create a Strength workout. Quick-add a catalog exercise with a known tracking combination. Confirm it has zero set rows and **Add Set** is available. Save, reopen the workout, and verify that the exercise still has zero sets.
2. Create a Circuit workout with two exercises. Confirm both start with zero sets. In the circuit dialog, add a set to one exercise, enter a value, then remove it. Confirm both exercises remain selected. Save and reopen. Verify that both exercises, their order, and the circuit rounds and rest period are intact.
3. In each saved workout, add a set to the setless exercise. Verify it starts at set 1 and shows only the chosen catalog metrics. Save and reopen, then remove the final set and save again. Confirm the exercise remains in the same group or circuit. Leave another exercise with populated sets and confirm its values survive both saves.
4. In **Templates → Create Template**, save a Strength and a Circuit template with a mix of setless and populated exercises. Verify **No starting sets** in the preview. Reopen the editor, edit the template, duplicate it, and apply each copy in **Create Workout**. Confirm empty sets, populated sets, tracking combinations, and group or circuit membership survive.
5. With a disposable Supabase test account, save one of the workouts offline and verify it reopens locally. Reconnect and use the app's manual refresh. On a second device or clean test install signed into the same account, load the workout and confirm no set row appears for the setless exercise. Repeat after adding a set, refreshing, and deleting the final set. Confirm the exercise stays present and a different account cannot see the workout.
6. Open or create an interval Cardio workout and verify intervals still behave as before.
