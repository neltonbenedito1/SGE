import { AppLoader } from './AppLoader';

interface LoadingScreenProps {
  title?: string;
  subtitle?: string;
  message?: string;
  fullScreen?: boolean;
}

/** Mantém a assinatura antiga; os textos já não são apresentados. */
export const SamsungLoadingScreen = ({ fullScreen = true }: LoadingScreenProps) => <AppLoader fullScreen={fullScreen} />;
