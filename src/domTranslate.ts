/**
 * Muitos textos dos painéis estão escritos directamente em português, por isso mudar o idioma não os
 * alterava. Este módulo traduz no ecrã os textos da interface quando o idioma é o inglês.
 * As linhas das tabelas (dados introduzidos pelos utilizadores) nunca são traduzidas.
 */
import i18n from './i18n';

const PAIRS = `Modo escuro=Dark mode|Configurações=Settings|Cookies & Privacidade=Cookies & Privacy|Estudantes=Students|Estudante=Student|Utilizadores=Users|Categorias=Categories|Permissões Globais=Global Permissions|Actividades=Activities|Análise Administrativa=Administrative Analysis|Análises & Analytics=Reports & Analytics|Distritos / Províncias=Districts / Provinces|Docentes=Teachers|Docente=Teacher|Turmas=Class Groups|Calendário & Horários=Calendar & Timetables|Plano de Aulas=Lesson Plans|Pauta Geral=Grade Sheet|Lançamento (Notas)=Grade Entry|Controle de Assiduidade=Attendance|Biblioteca Digital=Digital Library|Notificações=Notifications|Centro de Ajuda (FAQ)=Help Centre (FAQ)|Solicitações de Suporte=Support Requests|Escolas=Schools|Salas de Aula=Classrooms|Disciplinas=Subjects|Classes=Grades|Dashboard Global=Global Dashboard|Contas & Clientes=Accounts & Clients|Planos & Limites=Plans & Limits|Histórico Pagamentos=Payment History|Moeda & Sistema=Currency & System|Servidores SMTP=SMTP Servers|Config. Notificações=Notification Settings|Super Administradores=Super Administrators|Visão geral=Overview|Perguntas frequentes=Frequently asked questions|Perguntas Frequentes=Frequently Asked Questions|Artigos e tutoriais=Articles and tutorials|Artigos e Tutoriais=Articles and Tutorials|Publicação=Publishing|Equipa=Team|Agentes IA=AI Agents|Agentes de IA=AI Agents|Solicitações=Requests|Distribuição=Distribution|Auditoria Geral=General Audit|Auditoria=Audit|Logs Criptografados=Encrypted Logs|Observabilidade & SLO=Observability & SLO|Ambiente de Teste=Test Environment|Sair da Unidade=Leave School|Sair da Conta=Sign out|Comunicação=Communication|Principal=Main|Administração=Administration|MEMBRO=MEMBER|ASSINANTE=SUBSCRIBER|Académico=Academic|Estrutura=Structure|Clientes=Clients|Faturamento=Billing|Painel de Controle=Control Panel|Logado como:=Signed in as:|Ações=Actions|Importar Dados=Import Data|Status=Status|Média Geral=Overall Average|Padrão=Default|Actividades Activas=Active Activities|Últimos Clientes Ativados=Latest Activated Clients|Registrar Renovação Manual=Record Manual Renewal|Distribuição de Planos de Assinatura=Subscription Plan Distribution|Dashboard de Vendas Global=Global Sales Dashboard|Clientes Ativos=Active Clients|Unidades / Escolas=Units / Schools|Central de Atendimento em Tempo Real=Live Support Centre|Contas Próximas ao Vencimento=Accounts Expiring Soon|A Vencer / Suspensos=Expiring / Suspended|Abrir Solicitações=Open Requests|Evolução Mensal do Faturamento=Monthly Revenue Trend|Faturamento Acumulado=Total Revenue|Escolas Ativas=Active Schools|Aproveitamento Académico em Tempo Real=Live Academic Performance|Total Docentes=Total Teachers|Painel de Controlo em Tempo Real=Live Control Panel|Utilizadores por Categoria=Users by Category|Capacidade Real=Actual Capacity|Gerir Permissões Globais=Manage Global Permissions|Distribuição Geográfica das Escolas Registadas=Geographic Distribution of Schools|Total Turmas=Total Class Groups|Painel Geral=General Dashboard|Lotação das Turmas=Class Occupancy|Limpar Filtros=Clear Filters|Escola Associada=Associated School|Exame=Exam|Média Final=Final Average|Controle de Contas & Clientes=Accounts & Clients|Contacto / Admin=Contact / Admin|Plano=Plan|Vencimento=Due date|Instituição / Slug=Institution / Slug|Módulos Ativados=Enabled Modules|Novo Plano=New Plan|Planos de Subscrição=Subscription Plans|Plano Básico=Basic Plan|mensal=monthly|Limites de Escopo=Scope Limits|Editar Regras=Edit Rules|Definição de Planos & Limites=Plans & Limits Setup|Expiração / Vencimento=Expiry / Due date|Ações Rápidas=Quick Actions|Total Recebido=Total Received|Histórico de Cobrança=Billing History|Nome / Slug=Name / Slug|Painel Financeiro Geral=Financial Overview|Total Instituições=Total Institutions|Plano Contratado=Subscribed Plan|Selecionar Moeda Global=Select Global Currency|Aplicar Moeda em Todo o Sistema=Apply Currency System-wide|E-mail do Remetente=Sender E-mail|Porta=Port|Testar Conexão SMTP=Test SMTP Connection|Salvar Configurações=Save Settings|Salvar Preferências=Save Preferences|Redefinir Padrões=Reset Defaults|Via Sistema=In-app|Via E-mail=By E-mail|Nome Completo=Full Name|E-mail Institucional=Institutional E-mail|Confirmar Senha=Confirm Password|Gestão de Super Administradores=Super Administrator Management|Total de Perguntas e Artigos=Total Questions and Articles|Gerir Categorias=Manage Categories|Rascunhos=Drafts|Publicadas=Published|Nova Pergunta=New Question|Categorias da Base de Conhecimento=Knowledge Base Categories|Distribuição por Função=Distribution by Role|Visão Geral da Central de Atendimento=Support Centre Overview|Equipa, Departamentos e Permissões=Team, Departments and Permissions|Distribuição e Filas=Distribution and Queues|Desempenho por Departamento=Performance by Department|Solicitações por Categoria=Requests by Category|Analytics de Atendimento=Support Analytics|Reiniciar Ambiente=Reset Environment|Voltar ao Painel=Back to Dashboard|Trilha de Auditoria (Logs)=Audit Trail (Logs)|Baixar Logs=Download Logs|Atualizar Métricas=Refresh Metrics|Gestão de Actividades=Activity Management|Actividades Concluídas=Completed Activities|Nova Actividade=New Activity|Minhas Actividades=My Activities|Actividades Pendentes=Pending Activities|Actividades e Tarefas Pendentes=Pending Activities and Tasks|Livros Cadastrados=Registered Books|Turmas Sem Aulas=Class Groups Without Lessons|Alunos Sem Turma=Students Without Class|Docentes Sem Escola=Teachers Without School|Relatórios Mensais=Monthly Reports|Data Inicial=Start Date|Data Final=End Date|Exportar CSV=Export CSV|Feminino=Female|Masculino=Male|Aprovados=Passed|Reprovados=Failed|Estudantes Ativos=Active Students|Recuperação=Recovery|Avaliação de Desempenho=Performance Review|Média de Notas=Grade Average|Baixar PDF Completo=Download Full PDF|Taxa de Aprovação=Pass Rate|Ativo=Active|Activo=Active|Inativo=Inactive|Salvar=Save|Guardar=Save|Cancelar=Cancel|Editar=Edit|Excluir=Delete|Eliminar=Delete|Adicionar=Add|Adicionar conta=Add account|Fechar=Close|Voltar=Back|Pesquisar=Search|Atualizar=Refresh|Enviar=Send|Ler tudo=Mark all read|Nenhuma notificação por enquanto=No notifications yet|Todas as Escolas=All Schools|Todos os Trimestres=All Terms|Sinalização de Desempenho=Performance Flags`;

const EN = new Map(PAIRS.split('|').map((p) => p.split('=') as [string, string]));
const originals = new WeakMap<Node, Map<string, { pt: string; en: string }>>();
const ATTRS = ['title', 'placeholder', 'aria-label'];

/** Devolve o valor a mostrar para `current`, ou null se não houver nada a mudar. */
function next(node: Node, key: string, current: string, english: boolean): string | null {
  const saved = originals.get(node)?.get(key);
  if (!english) return saved && current === saved.en ? saved.pt : null;
  // Mantém espaços, contadores "(3)" e o "*" dos campos obrigatórios.
  const [, lead, core, tail] = current.match(/^(\s*)([\s\S]*?)((?:\s*\(\d+\))?(?:\s*\*)?\s*)$/) as RegExpMatchArray;
  const translated = EN.get(core) ?? EN.get(current.trim());
  if (!translated) return null;
  const value = EN.has(core) ? lead + translated + tail : translated;
  if (value === current) return null;
  if (!originals.has(node)) originals.set(node, new Map());
  originals.get(node)!.set(key, { pt: current, en: value });
  return value;
}

function apply(root: Node) {
  const english = (i18n.language || 'pt').startsWith('en');
  const skip = (el: Element | null) => !el || !!el.closest('tbody, textarea, script, style, [contenteditable="true"]');
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      if (skip(node.parentElement)) return;
      const value = next(node, '#text', node.nodeValue || '', english);
      if (value !== null) node.nodeValue = value;
      return;
    }
    if (!(node instanceof Element)) return;
    if (!node.closest('tbody')) {
      for (const name of ATTRS) {
        const current = node.getAttribute(name);
        const value = current === null ? null : next(node, name, current, english);
        if (value !== null) node.setAttribute(name, value);
      }
    }
    node.childNodes.forEach(visit);
  };
  visit(root);
}

export function startDomTranslation() {
  new MutationObserver((changes) => {
    // Em português nada há a fazer até o idioma mudar.
    if (!(i18n.language || 'pt').startsWith('en')) return;
    for (const change of changes) {
      if (change.type === 'childList') change.addedNodes.forEach(apply);
      else apply(change.target);
    }
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
  i18n.on('languageChanged', () => apply(document.body));
  apply(document.body);
}
