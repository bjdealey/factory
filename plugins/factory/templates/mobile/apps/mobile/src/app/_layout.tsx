import * as Sentry from '@sentry/react-native';
import { Stack } from 'expo-router';
import { productName } from '@{{name}}/shared';
import { startReport } from '../factory/report';
import { initSentry } from '../sentry';

initSentry();
startReport();

const screenOptions = { title: productName };

function Layout() {
  return <Stack screenOptions={screenOptions} />;
}

export default Sentry.wrap(Layout);
