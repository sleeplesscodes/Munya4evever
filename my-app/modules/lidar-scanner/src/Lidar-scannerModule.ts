import { NativeModule, requireNativeModule } from 'expo';

declare class Lidar-scannerModule extends NativeModule<{}> {}

export default requireNativeModule<Lidar-scannerModule>('Lidar-scanner');
