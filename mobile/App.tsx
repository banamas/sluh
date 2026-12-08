import { DarkTheme, NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { initialWindowMetrics, SafeAreaProvider } from 'react-native-safe-area-context';
import { AboutScreen } from './src/screens/AboutScreen';
import { CameraScreen } from './src/screens/CameraScreen';
import { DemoScreen } from './src/screens/DemoScreen';
import { DestinationScreen } from './src/screens/DestinationScreen';
import { HelperScreen } from './src/screens/HelperScreen';
import { HistoryScreen } from './src/screens/HistoryScreen';
import { HomeScreen } from './src/screens/HomeScreen';
import { LoginScreen } from './src/screens/LoginScreen';
import { MapScreen } from './src/screens/MapScreen';
import { NavigationScreen } from './src/screens/NavigationScreen';
import { NearbyScreen } from './src/screens/NearbyScreen';
import { OnboardingScreen } from './src/screens/OnboardingScreen';
import { RegisterScreen } from './src/screens/RegisterScreen';
import { ReportScreen } from './src/screens/ReportScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import { SosScreen } from './src/screens/SosScreen';
import { TrustedScreen } from './src/screens/TrustedScreen';
import { init, navRef, type RootParams } from './src/session/controller';
import { useSettings } from './src/state/settings';
import { useTheme } from './src/ui/theme';
import { useReducedMotion } from './src/ui/widgets';

const Stack = createNativeStackNavigator<RootParams>();

// Deep links: sluh://listen, sluh://where, sluh://sos, sluh://invite/CODE are handled by the
// controller (Linking); the navigator itself needs no URL mapping.
export default function App() {
  const [ready, setReady] = useState(false);
  const onboarded = useSettings((s) => s.onboarded);
  const still = useReducedMotion();
  const t = useTheme();
  useEffect(() => {
    init().finally(() => setReady(true));
  }, []);

  if (!ready) {
    return (
      <View style={{ flex: 1, backgroundColor: t.c.bg, alignItems: 'center', justifyContent: 'center' }} accessible accessibilityLabel="SLUH загружается">
        <ActivityIndicator size="large" color={t.c.accent} />
      </View>
    );
  }

  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <StatusBar style="light" />
      <NavigationContainer
        ref={navRef}
        theme={{ ...DarkTheme, colors: { ...DarkTheme.colors, background: t.c.bg, card: t.c.surface, text: t.c.text, primary: t.c.accent, border: t.c.border } }}
      >
        <Stack.Navigator initialRouteName={onboarded ? 'Home' : 'Onboarding'} screenOptions={{ headerShown: false, animation: still ? 'none' : 'fade' }}>
          <Stack.Screen name="Onboarding" component={OnboardingScreen} />
          <Stack.Screen name="Login" component={LoginScreen} />
          <Stack.Screen name="Register" component={RegisterScreen} />
          <Stack.Screen name="Home" component={HomeScreen} />
          <Stack.Screen name="Destination" component={DestinationScreen} />
          <Stack.Screen name="Navigation" component={NavigationScreen} />
          <Stack.Screen name="Camera" component={CameraScreen} />
          <Stack.Screen name="Nearby" component={NearbyScreen} />
          <Stack.Screen name="Report" component={ReportScreen} />
          <Stack.Screen name="History" component={HistoryScreen} />
          <Stack.Screen name="Settings" component={SettingsScreen} />
          <Stack.Screen name="Demo" component={DemoScreen} />
          <Stack.Screen name="Map" component={MapScreen} />
          <Stack.Screen name="Sos" component={SosScreen} />
          <Stack.Screen name="About" component={AboutScreen} />
          <Stack.Screen name="Trusted" component={TrustedScreen} />
          <Stack.Screen name="Helper" component={HelperScreen} />
        </Stack.Navigator>
      </NavigationContainer>
    </SafeAreaProvider>
  );
}
