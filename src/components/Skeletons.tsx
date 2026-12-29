import { AppLoader } from './AppLoader';

interface ModuleSkeletonProps {
  title?: string;
  rows?: number;
  variant?: 'default' | 'table' | 'cards' | 'compact';
}

/** Carregamento de módulos: usa o carregador padrão do sistema. */
export const ModuleSkeleton = (_props: ModuleSkeletonProps) => <AppLoader />;

export default ModuleSkeleton;
