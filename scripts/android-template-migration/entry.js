import {registerRootComponent} from 'expo';
import * as SQLite from 'expo-sqlite';
import {getInfoAsync} from 'expo-file-system/legacy';
import React, {useEffect, useState} from 'react';
import {Platform, Text} from 'react-native';
import {initializeWorkoutTemplateSchema} from '../../services/workoutTemplateSchema';
import {runNative} from './scenario.cjs';

const nonce = process.env.EXPO_PUBLIC_STAGE_4D1_RUN;
let started = false;

function MigrationTest() {
  const [status, setStatus] = useState('Ready');
  useEffect(() => {
    if (!__DEV__ || Platform.OS !== 'android' || !/^[a-f0-9]{32}$/.test(nonce) || started) return;
    started = true;
    setStatus('Running isolated SQLite migration');
    const report = result => {
      console.log('STAGE_4D1_NATIVE ' + JSON.stringify({nonce, ...result}));
      setStatus(result.ok ? 'Migration verification passed' : 'Migration verification failed');
    };
    runNative(SQLite, initializeWorkoutTemplateSchema, nonce, async path => (await getInfoAsync('file://' + path)).exists)
      .then(results => report({ok: true, results}), error => report({ok: false, message: String(error)}));
  }, []);
  return React.createElement(Text, {style: {padding: 36}}, 'Stage 4D.1: ' + status);
}

registerRootComponent(MigrationTest);
