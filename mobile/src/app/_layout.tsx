import type { ReactNode } from 'react';
import { Platform, View } from 'react-native';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useFonts, Inter_400Regular, Inter_500Medium, Inter_600SemiBold, Inter_700Bold } from '@expo-google-fonts/inter';
import { AuthProvider, useAuth } from '@/lib/auth';
import { Loading } from '@/components/ui';
import { colors, type } from '@/components/theme';

export default function RootLayout() {
  // iOS uses the system font (San Francisco); Android and the web use Inter.
  const [fontsLoaded] = useFonts({ Inter_400Regular, Inter_500Medium, Inter_600SemiBold, Inter_700Bold });
  if (!fontsLoaded && Platform.OS !== 'ios') return null;

  return (
    <AuthProvider>
      <StatusBar style="dark" />
      {/* On a wide browser window the app keeps a phone-like column. */}
      <View style={{ flex: 1, backgroundColor: Platform.OS === 'web' ? '#E5E5EA' : colors.background }}>
        <View style={{ flex: 1, width: '100%', maxWidth: Platform.OS === 'web' ? 520 : undefined, alignSelf: 'center' }}>
          <AuthGate>
          <Stack
            screenOptions={{
              headerStyle: { backgroundColor: colors.background },
              headerShadowVisible: false,
              headerTintColor: colors.tint,
              headerTitleStyle: { ...type.headline, color: colors.label },
              headerTitleAlign: 'center',
              headerBackButtonDisplayMode: 'minimal',
              contentStyle: { backgroundColor: colors.background },
            }}>
            <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
            <Stack.Screen name="login" options={{ headerShown: false }} />
            <Stack.Screen name="change-password" options={{ title: 'Password' }} />
            <Stack.Screen name="receive-cash/[id]" options={{ title: 'Receive Cash' }} />
            <Stack.Screen name="payout/[id]" options={{ title: 'Pay Out' }} />
            <Stack.Screen name="transaction/[id]" options={{ title: 'Transfer' }} />
          </Stack>
          </AuthGate>
        </View>
      </View>
    </AuthProvider>
  );
}

/** Screens render only after the saved session (or a hand-off code) has been checked, so no request goes out unauthenticated. */
function AuthGate({ children }: { children: ReactNode }) {
  const { loading } = useAuth();
  return loading ? <Loading /> : <>{children}</>;
}
