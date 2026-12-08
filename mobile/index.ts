import { registerRootComponent } from 'expo';
// Defines the background-location task at startup (required by expo-task-manager).
import './src/services/location';
import App from './App';

registerRootComponent(App);
