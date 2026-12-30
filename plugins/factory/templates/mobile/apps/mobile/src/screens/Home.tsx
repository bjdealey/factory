import { StyleSheet, Text, View } from 'react-native';
import { productName } from '@{{name}}/shared';

export function Home() {
  return (
    <View style={styles.screen} testID="home">
      <Text accessibilityRole="header" style={styles.title}>
        {productName}
      </Text>
      <Text>It works. Define and Build will replace this screen.</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  title: { fontSize: 28, fontWeight: '700', textAlign: 'center' },
});
