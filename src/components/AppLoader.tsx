/** Carregamento padrão do sistema: logótipo e barra horizontal, sem texto (desenhado em professional.css). */
export function AppLoader({ fullScreen = false }: { fullScreen?: boolean }) {
  return <div role="status" aria-label="A carregar" className={fullScreen ? 'sge-loader sge-loader-full' : 'sge-loader'} />;
}
