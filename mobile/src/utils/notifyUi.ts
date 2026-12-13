import { Alert, Platform } from 'react-native';

export function showNotice(title: string, message: string): void {
  if (Platform.OS === 'web') {
    const winAlert = (globalThis as { alert?: (msg: string) => void }).alert;
    if (typeof winAlert === 'function') {
      winAlert(`${title}\n\n${message}`);
    }
    return;
  }
  Alert.alert(title, message);
}
