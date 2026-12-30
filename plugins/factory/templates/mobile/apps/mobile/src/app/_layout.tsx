import * as Sentry from '@sentry/react-native';
import { Stack } from 'expo-router';
import { productName } from '@{{name}}/shared';
import { initSentry } from '../sentry';

initSentry();

const screenOptions = { title: productName };

function Layout() {
  return <Stack screenOptions={screenOptions} />;
}

export default Sentry.wrap(Layout);
