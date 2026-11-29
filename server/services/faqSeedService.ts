/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Catálogo Base de Artigos e Perguntas Frequentes (FAQ) dos Módulos do Tenant
 * - Publicado com tenant_id = 'global', visibilidade = 'todos' e estado = 'publicado'
 * - Utilizável pela IA como base de resposta verificada
 * - Execução idempotente: preserva alterações manuais efectuadas pelo Superadmin
 */

import { getFirestoreInstance, AuthenticatedUser } from '../middleware/auth';
import { recordAuditLog } from '../security/audit';
import type { FaqArticle, FaqCategory, FaqTipo, FaqVisibilidade } from '../../src/types';
import { extractPlainText, sanitizeRichTextHtml, slugify } from './faqService';

const FAQ_CATEGORIES_COL = 'faq_categories';
const FAQ_ARTICLES_COL = 'faq_articles';

interface SeedCategoryDef {
  id: string;
  nome: string;
  descricao: string;
  ordem: number;
}

interface SeedArticleDef {
  id: string;
  categoria_id: string;
  tipo: FaqTipo;
  titulo: string;
  pergunta: string;
  resposta_html: string;
  palavras_chave: string[];
  prioridade: number;
}

export const TENANT_FAQ_SEED_CATEGORIES: SeedCategoryDef[] = [
  {
    id: 'faqcat_tenant_painel',
    nome: 'Painel Principal, Actividades e Analytics',
    descricao: 'Dashboard por perfil, gestão de tarefas atribuídas, análise administrativa e exportação de relatórios.',
    ordem: 1,
  },
  {
    id: 'faqcat_tenant_estrutura',
    nome: 'Estrutura: Províncias, Escolas e Salas',
    descricao: 'Configuração de províncias/distritos, unidades escolares, turnos, tolerâncias de atraso e salas de aula.',
    ordem: 2,
  },
  {
    id: 'faqcat_tenant_estudantes',
    nome: 'Estudantes, Matrículas e Processos',
    descricao: 'Matrículas, verificação de lotação, QR Code de estudante, ficha académica e dossiê individual.',
    ordem: 3,
  },
  {
    id: 'faqcat_tenant_docentes',
    nome: 'Docentes e Planos de Aula',
    descricao: 'Cadastro de docentes, afectação a escolas/disciplinas, criação e aprovação de planos de aula.',
    ordem: 4,
  },
  {
    id: 'faqcat_tenant_turmas',
    nome: 'Turmas, Disciplinas, Classes e Cursos',
    descricao: 'Estrutura curricular, criação de turmas por ano lectivo, disciplinas/cadeiras, classes e cursos.',
    ordem: 5,
  },
  {
    id: 'faqcat_tenant_pautas',
    nome: 'Pautas, Notas e Calendário Escolar',
    descricao: 'Lançamento e publicação de notas, Pauta Geral, cálculo de médias, horários, férias e feriados.',
    ordem: 6,
  },
  {
    id: 'faqcat_tenant_assiduidade',
    nome: 'Assiduidade, Faltas e Presenças',
    descricao: 'Controlo diário de presenças por turno, leitura de QR Code, tolerâncias e registo de faltas.',
    ordem: 7,
  },
  {
    id: 'faqcat_tenant_biblioteca',
    nome: 'Biblioteca Digital e Acervo',
    descricao: 'Catálogo de livros, leitura online em PDF, descarregamentos, reservas e permissões de acesso.',
    ordem: 8,
  },
  {
    id: 'faqcat_tenant_admin',
    nome: 'Utilizadores, Permissões e Configurações',
    descricao: 'Contas do tenant, matriz de permissões globais, formulários customizados, notificações, SMTP e backup.',
    ordem: 9,
  },
  {
    id: 'faqcat_tenant_suporte',
    nome: 'Centro de Ajuda e Solicitações de Suporte',
    descricao: 'Pesquisa na base de conhecimento, abertura de tickets, acompanhamento de respostas e avaliação.',
    ordem: 10,
  },
];

export const TENANT_FAQ_SEED_ARTICLES: SeedArticleDef[] = [
  // 1. PAINEL PRINCIPAL, ACTIVIDADES E ANALYTICS
  {
    id: 'faqart_tenant_painel_faq_1',
    categoria_id: 'faqcat_tenant_painel',
    tipo: 'faq',
    titulo: 'O que posso consultar no Dashboard inicial do meu perfil?',
    pergunta: 'O que posso consultar no Dashboard inicial do meu perfil?',
    prioridade: 95,
    palavras_chave: ['dashboard', 'painel principal', 'kpi', 'perfil', 'atalhos', 'resumo'],
    resposta_html: `
      <p>O <strong>Dashboard</strong> adapta-se automaticamente ao perfil do utilizador autenticado no tenant:</p>
      <ul>
        <li><strong>Administradores e Directores:</strong> visualizam indicadores globais de escolas, docentes, estudantes activos, turmas, alertas de desempenho e atalhos rápidos para os módulos mais utilizados.</li>
        <li><strong>Docentes:</strong> acedem às suas turmas e disciplinas afectas, aulas agendadas para o dia, planos de aula pendentes e atalhos para o lançamento de notas.</li>
        <li><strong>Estudantes e Encarregados:</strong> consultam o resumo académico, notas publicadas, assiduidade, notificações institucionais e acesso directo à Biblioteca Digital e Centro de Ajuda.</li>
      </ul>
      <p>Utilize o botão de actualização no topo de cada módulo sempre que pretender sincronizar os contadores com os registos mais recentes.</p>
    `,
  },
  {
    id: 'faqart_tenant_painel_faq_2',
    categoria_id: 'faqcat_tenant_painel',
    tipo: 'faq',
    titulo: 'Como acompanhar e concluir tarefas no módulo Actividades?',
    pergunta: 'Como acompanhar e concluir tarefas no módulo Actividades?',
    prioridade: 88,
    palavras_chave: ['actividades', 'tarefas', 'pendentes', 'minhas', 'concluir', 'prioridade'],
    resposta_html: `
      <p>O módulo <strong>Actividades</strong> centraliza pendências operacionais e administrativas atribuídas aos membros da instituição.</p>
      <ol>
        <li>Aceda a <strong>Principal &gt; Actividades</strong> no menu lateral.</li>
        <li>Alterne entre os separadores <strong>Activas</strong>, <strong>Minhas</strong> e <strong>Concluídas</strong> para filtrar as tarefas pelo seu responsável.</li>
        <li>Use os filtros de <strong>Severidade</strong>, <strong>Categoria</strong> ou pesquisa por texto para localizar rapidamente uma pendência.</li>
        <li>Ao finalizar a acção solicitada, clique em <strong>Concluir</strong> e registe a nota de encerramento para que a equipa receba confirmação.</li>
      </ol>
    `,
  },
  {
    id: 'faqart_tenant_painel_art_1',
    categoria_id: 'faqcat_tenant_painel',
    tipo: 'artigo_tutorial',
    titulo: 'Guia de Análises & Analytics: Indicadores, Filtros e Relatórios',
    pergunta: 'Como utilizar o módulo Análises & Analytics para acompanhar o desempenho escolar e gerar relatórios?',
    prioridade: 92,
    palavras_chave: ['analytics', 'analises', 'relatorios', 'pdf', 'desempenho', 'indicadores', 'graficos'],
    resposta_html: `
      <h3>Visão geral do módulo Analytics</h3>
      <p>O módulo <strong>Análises &amp; Analytics</strong> reúne métricas consolidadas sobre matrículas, distribuição por género, taxa de aprovação em pautas, desempenho docente e execução de planos de aula.</p>
      <h3>Como filtrar e interpretar os dados</h3>
      <ol>
        <li>Seleccione a <strong>Escola / Unidade</strong> pretendida no filtro superior caso o tenant administre mais de uma unidade orgânica.</li>
        <li>Analise os cartões de resumo e os gráficos comparativos por turma, disciplina e período lectivo.</li>
        <li>Consulte o separador de <strong>Avaliação de Desempenho</strong> para verificar a evolução académica e sinalizar casos com aproveitamento crítico.</li>
      </ol>
      <h3>Exportação e geração de relatórios</h3>
      <p>Pode solicitar a geração assíncrona de <strong>Relatórios Mensais</strong> ou exportações em <strong>PDF</strong> sem bloquear a navegação. Assim que o processamento em segundo plano terminar, o documento fica disponível para descarregamento.</p>
    `,
  },

  // 2. ESTRUTURA: PROVÍNCIAS, ESCOLAS E SALAS
  {
    id: 'faqart_tenant_estrutura_faq_1',
    categoria_id: 'faqcat_tenant_estrutura',
    tipo: 'faq',
    titulo: 'Qual a ordem recomendada para configurar Províncias, Escolas e Salas de Aula?',
    pergunta: 'Qual a ordem recomendada para configurar Províncias, Escolas e Salas de Aula?',
    prioridade: 90,
    palavras_chave: ['provincias', 'distritos', 'escolas', 'salas', 'estrutura', 'configuracao inicial'],
    resposta_html: `
      <p>Para garantir que todas as associações funcionam sem restrições desde o primeiro dia, siga esta sequência:</p>
      <ol>
        <li><strong>Distritos / Províncias:</strong> registe primeiro a localização geográfica da instituição.</li>
        <li><strong>Escolas / Polos / Unidades:</strong> crie a unidade escolar associando-a à província/distrito correspondente, definindo regimes de funcionamento e direcção.</li>
        <li><strong>Salas de Aula:</strong> cadastre as salas associadas à escola com a respectiva capacidade máxima e tipo (Normal, Laboratório ou Informática).</li>
      </ol>
      <p>Após concluir esta etapa, já poderá criar turmas, associar docentes e matricular estudantes com controlo real de vagas.</p>
    `,
  },
  {
    id: 'faqart_tenant_estrutura_faq_2',
    categoria_id: 'faqcat_tenant_estrutura',
    tipo: 'faq',
    titulo: 'Como definir turnos e tolerâncias de atraso em cada escola?',
    pergunta: 'Como definir turnos e tolerâncias de atraso em cada escola?',
    prioridade: 86,
    palavras_chave: ['turnos', 'manha', 'tarde', 'noite', 'tolerancia', 'escola', 'assiduidade'],
    resposta_html: `
      <p>Cada escola possui configurações próprias de regime e tolerância utilizadas directamente pelo módulo de Assiduidade:</p>
      <ul>
        <li>Edite a escola pretendida em <strong>Estrutura &gt; Escolas</strong>.</li>
        <li>Active os regimes em funcionamento: <strong>Manhã</strong>, <strong>Tarde</strong> e/ou <strong>Noite</strong>.</li>
        <li>Ative a opção <strong>Controlar Assiduidade</strong> e ajuste os horários limite de tolerância (por exemplo, 07:15 para Manhã, 12:15 para Tarde e 18:15 para Noite).</li>
      </ul>
      <p>Os registos efectuados após o limite configurado passam a ser assinalados conforme a política de pontualidade da escola.</p>
    `,
  },
  {
    id: 'faqart_tenant_estrutura_art_1',
    categoria_id: 'faqcat_tenant_estrutura',
    tipo: 'artigo_tutorial',
    titulo: 'Manual de Estrutura Institucional: Escolas, Directores e Salas de Aula',
    pergunta: 'Como configurar e gerir escolas, responsáveis directivos e salas de aula no SGE?',
    prioridade: 89,
    palavras_chave: ['manual escolas', 'director', 'director pedagogico', 'salas de aula', 'capacidade', 'logo'],
    resposta_html: `
      <h3>1. Cadastro completo de uma unidade escolar</h3>
      <p>No menu <strong>Estrutura &gt; Escolas</strong>, clique em <strong>Adicionar nova Escola</strong> e preencha os dados institucionais: nome oficial, tipo de instituição, província, endereço, contactos, coordenadas geográficas e logótipo.</p>
      <h3>2. Nomeação de Director e Director Pedagógico</h3>
      <p>Pode vincular utilizadores ou docentes ao cargo de <strong>Director</strong> e <strong>Director Pedagógico</strong> na própria ficha da escola. Estes responsáveis passam a ter visibilidade gerencial sobre pautas, planos de aula e indicadores da unidade.</p>
      <h3>3. Gestão de Salas de Aula</h3>
      <p>Em <strong>Estrutura &gt; Salas de Aula</strong>, associe cada sala física à escola e indique a sua lotação máxima. Ao agendar disciplinas no calendário, o sistema facilita a escolha das salas disponíveis evitando conflitos de ocupação.</p>
    `,
  },

  // 3. ESTUDANTES, MATRÍCULAS E PROCESSOS INDIVIDUAIS
  {
    id: 'faqart_tenant_estudantes_faq_1',
    categoria_id: 'faqcat_tenant_estudantes',
    tipo: 'faq',
    titulo: 'Por que motivo uma turma aparece como lotada ao matricular um novo estudante?',
    pergunta: 'Por que motivo uma turma aparece como lotada ao matricular um novo estudante?',
    prioridade: 94,
    palavras_chave: ['turma lotada', 'lotacao', 'vagas', 'matricula', 'capacidade', 'regime'],
    resposta_html: `
      <p>Durante a matrícula ou edição de estudante, o SGE valida em tempo real o número de estudantes activos já inscritos na combinação <strong>Turma + Regime</strong> (Diurno/Nocturno).</p>
      <p>Se o número de inscritos atingir a capacidade definida na turma, o sistema bloqueia novas alocações para evitar sobrelotação. Para resolver:</p>
      <ul>
        <li>Verifique se o estudante deve ser matriculado noutro <strong>regime</strong> ou noutra turma com vagas livres; ou</li>
        <li>Aceda a <strong>Académico &gt; Turmas</strong> e aumente a <strong>Capacidade Máxima</strong> caso a sala comporte mais lugares.</li>
      </ul>
    `,
  },
  {
    id: 'faqart_tenant_estudantes_faq_2',
    categoria_id: 'faqcat_tenant_estudantes',
    tipo: 'faq',
    titulo: 'Como consultar ou imprimir o QR Code de identificação do estudante?',
    pergunta: 'Como consultar ou imprimir o QR Code de identificação do estudante?',
    prioridade: 85,
    palavras_chave: ['qr code', 'estudante', 'cartao', 'presenca', 'validacao'],
    resposta_html: `
      <p>Cada estudante matriculado possui um <strong>QR Code criptografado</strong> para validação rápida de presenças e identificação escolar:</p>
      <ol>
        <li>Aceda a <strong>Académico &gt; Estudantes</strong> e localize o estudante na lista.</li>
        <li>Clique na acção do cartão/QR Code junto ao registo do estudante (ou aceda através do seu próprio Portal do Estudante).</li>
        <li>O código pode ser apresentado no ecrã ou impresso para leitura no módulo <strong>Controle de Assiduidade</strong>.</li>
      </ol>
    `,
  },
  {
    id: 'faqart_tenant_estudantes_faq_3',
    categoria_id: 'faqcat_tenant_estudantes',
    tipo: 'faq',
    titulo: 'Como funciona o Processo Individual e a ficha académica do estudante?',
    pergunta: 'Como funciona o Processo Individual e a ficha académica do estudante?',
    prioridade: 87,
    palavras_chave: ['processo individual', 'dossier', 'ficha academica', 'documentos', 'transferencia'],
    resposta_html: `
      <p>O módulo <strong>Processo Individual</strong> reúne todo o historial documental e administrativo de estudantes e docentes:</p>
      <ul>
        <li><strong>Dossiers:</strong> mostra os documentos entregues, dados biográficos, encarregado de educação e alertas de informação em falta (com botão para notificar o estudante ou docente).</li>
        <li><strong>Fluxo de Solicitações:</strong> permite registar e acompanhar pedidos formais de <em>Matrícula</em>, <em>Transferência</em>, <em>Declarações</em> ou <em>Certificados</em>, alterando o estado entre Solicitação, Em Análise e Concluído.</li>
        <li><strong>Ficha Académica:</strong> centraliza num único painel os dados pessoais, inscrições, pautas, assiduidade e estado financeiro do estudante.</li>
      </ul>
    `,
  },
  {
    id: 'faqart_tenant_estudantes_art_1',
    categoria_id: 'faqcat_tenant_estudantes',
    tipo: 'artigo_tutorial',
    titulo: 'Guia Passo a Passo: Matrícula de Estudantes, Conta de Acesso e Facturação',
    pergunta: 'Como matricular um novo estudante com acesso ao portal, encarregado e geração automática de propina?',
    prioridade: 93,
    palavras_chave: ['matricula passo a passo', 'novo estudante', 'conta acesso', 'encarregado', 'propina', 'faturacao'],
    resposta_html: `
      <h3>1. Abrir o formulário de matrícula</h3>
      <p>Aceda a <strong>Académico &gt; Estudantes</strong> e clique em <strong>Adicionar novo Estudante</strong>. Se tiver um volume elevado de alunos, utilize também a opção de <strong>Importar Dados</strong> em lote.</p>
      <h3>2. Preencher os dados escolares e pessoais</h3>
      <ol>
        <li>Indique a <strong>Escola</strong>, o <strong>Nível de Ensino</strong>, a <strong>Turma</strong>, o <strong>Regime</strong> e o <strong>Número de Matrícula</strong>.</li>
        <li>Preencha os dados biográficos, documento de identificação, morada, condições de saúde/alergias e contacto de emergência.</li>
        <li>Associe o <strong>Encarregado de Educação</strong> para que este receba avisos de assiduidade e aproveitamento.</li>
      </ol>
      <h3>3. Acesso ao Portal e Facturação</h3>
      <p>Ao activar a opção <strong>Utilizador do Sistema</strong>, o SGE cria automaticamente a conta do estudante com palavra-passe temporária e obrigatoriedade de alteração no primeiro acesso. Se activar <strong>Facturado</strong>, é gerada a factura inicial de inscrição/propina de acordo com a periodicidade seleccionada (Mensal, Semestral ou Anual).</p>
    `,
  },

  // 4. DOCENTES E PLANOS DE AULA
  {
    id: 'faqart_tenant_docentes_faq_1',
    categoria_id: 'faqcat_tenant_docentes',
    tipo: 'faq',
    titulo: 'Como associar um docente a uma escola, turma e disciplina?',
    pergunta: 'Como associar um docente a uma escola, turma e disciplina?',
    prioridade: 90,
    palavras_chave: ['docente', 'professor', 'associar', 'escola', 'disciplina', 'turma'],
    resposta_html: `
      <p>No momento do cadastro em <strong>Académico &gt; Docentes</strong>, o administrador selecciona a <strong>Escola</strong> principal do docente, a sua especialidade e o número de registo.</p>
      <p>Depois do cadastro, pode afectá-lo:</p>
      <ul>
        <li>Como <strong>Director de Turma</strong> no formulário da turma (<strong>Académico &gt; Turmas</strong>);</li>
        <li>Como <strong>Docente Responsável</strong> ou colaborador nas disciplinas/cadeiras leccionadas (<strong>Académico &gt; Disciplinas</strong>).</li>
      </ul>
      <p>Por segurança académica, o sistema garante que um docente só seja alocado a turmas pertencentes à sua escola de afectação.</p>
    `,
  },
  {
    id: 'faqart_tenant_docentes_faq_2',
    categoria_id: 'faqcat_tenant_docentes',
    tipo: 'faq',
    titulo: 'Como funciona a aprovação e notificação dos Planos de Aula?',
    pergunta: 'Como funciona a aprovação e notificação dos Planos de Aula?',
    prioridade: 84,
    palavras_chave: ['plano de aulas', 'aprovar', 'direccao pedagogica', 'docente', 'notificacao'],
    resposta_html: `
      <p>No módulo <strong>Académico &gt; Plano de Aulas</strong>, os docentes registam os planos por turma, disciplina, data e período lectivo, detalhando objectivos, conteúdos, metodologia e recursos.</p>
      <ul>
        <li>Um plano criado pode ser guardado em rascunho ou submetido para revisão pedagógica.</li>
        <li>Utilizadores com permissão de aprovação (<strong>Administrador</strong> ou <strong>Director / Director Pedagógico</strong>) podem aprovar ou solicitar ajustes directamente no painel.</li>
        <li>Quando há aulas agendadas sem plano associado, o sistema permite notificar o docente responsável com um clique.</li>
      </ul>
    `,
  },
  {
    id: 'faqart_tenant_docentes_art_1',
    categoria_id: 'faqcat_tenant_docentes',
    tipo: 'artigo_tutorial',
    titulo: 'Manual do Docente: Planos de Aula, Horários e Declarações de Serviço',
    pergunta: 'Guia completo das funcionalidades disponíveis para gestão e trabalho diário dos docentes.',
    prioridade: 88,
    palavras_chave: ['manual docente', 'declaracao de servico', 'plano de aula', 'horario docente'],
    resposta_html: `
      <h3>1. Gestão de fichas de docentes</h3>
      <p>Em <strong>Académico &gt; Docentes</strong>, a direcção pode cadastrar novos professores, acompanhar o seu dossiê profissional em <strong>Processo Individual &gt; Docentes</strong> (admissão, progressão, avaliação de desempenho e licenças) e emitir declarações de serviço.</p>
      <h3>2. Elaboração do Plano de Aulas</h3>
      <ol>
        <li>Aceda a <strong>Académico &gt; Plano de Aulas</strong> e clique em <strong>Novo Plano de Aula</strong>.</li>
        <li>Seleccione a escola, turma, disciplina e periodicidade (Diário, Semanal ou Mensal).</li>
        <li>Preencha os temas, competências, actividades previstas e avaliação.</li>
        <li>Guarde e acompanhe o estado de aprovação pela coordenação pedagógica.</li>
      </ol>
      <h3>3. Consulta de Horários e Turmas</h3>
      <p>No <strong>Dashboard do Docente</strong> e em <strong>Calendário &amp; Horários</strong>, cada professor visualiza apenas as aulas, turmas e estudantes que lhe estão atribuídos, mantendo o foco e o isolamento dos dados.</p>
    `,
  },

  // 5. TURMAS, DISCIPLINAS, CLASSES E CURSOS
  {
    id: 'faqart_tenant_turmas_faq_1',
    categoria_id: 'faqcat_tenant_turmas',
    tipo: 'faq',
    titulo: 'Qual a diferença entre Classes Escolares, Cursos, Turmas e Disciplinas?',
    pergunta: 'Qual a diferença entre Classes Escolares, Cursos, Turmas e Disciplinas?',
    prioridade: 91,
    palavras_chave: ['classes', 'cursos', 'turmas', 'disciplinas', 'cadeiras', 'modulos', 'diferenca'],
    resposta_html: `
      <p>O SGE adapta os termos conforme o tipo de instituição (Escola, Instituto ou Universidade):</p>
      <ul>
        <li><strong>Classes / Cursos:</strong> representam o nível ou percurso formativo (ex.: 10ª Classe, Engenharia Informática ou Curso Técnico de Contabilidade).</li>
        <li><strong>Turmas:</strong> agrupam os estudantes num determinado ano lectivo, classe/curso, escola e capacidade máxima (ex.: Turma A - 10ª Classe).</li>
        <li><strong>Disciplinas / Cadeiras / Módulos:</strong> são as matérias leccionadas dentro de uma turma ou curso, com horário semanal, sala e docente responsável.</li>
      </ul>
    `,
  },
  {
    id: 'faqart_tenant_turmas_faq_2',
    categoria_id: 'faqcat_tenant_turmas',
    tipo: 'faq',
    titulo: 'Como funciona a transição de ano escolar e promoção de estudantes?',
    pergunta: 'Como funciona a transição de ano escolar e promoção de estudantes?',
    prioridade: 82,
    palavras_chave: ['transicao de ano', 'promocao', 'classes escolares', 'ano lectivo', 'passagem'],
    resposta_html: `
      <p>No módulo <strong>Classes / Cursos</strong>, existe uma ferramenta dedicada de transição académica para o novo ano lectivo.</p>
      <p>Ela permite seleccionar os estudantes elegíveis da classe ou ano curricular actual, verificar a sua situação final nas pautas e promovê-los em lote para a classe seguinte e respectiva turma do novo ano lectivo, preservando todo o histórico das avaliações anteriores.</p>
    `,
  },
  {
    id: 'faqart_tenant_turmas_art_1',
    categoria_id: 'faqcat_tenant_turmas',
    tipo: 'artigo_tutorial',
    titulo: 'Organização Curricular: Configurar Classes, Cursos, Turmas e Disciplinas',
    pergunta: 'Como estruturar a oferta formativa completa da instituição no SGE?',
    prioridade: 87,
    palavras_chave: ['oferta formativa', 'plano curricular', 'criar turma', 'criar disciplina', 'cadeiras'],
    resposta_html: `
      <h3>Passo 1: Criar Classes ou Cursos</h3>
      <p>Aceda a <strong>Académico &gt; Classes / Cursos</strong> e registe as classes de ensino (Pré-escolar, Primário, Secundário) ou cursos superiores/profissionais com duração e plano curricular.</p>
      <h3>Passo 2: Criar as Turmas do Ano Lectivo</h3>
      <p>Em <strong>Académico &gt; Turmas</strong>, clique em <strong>Adicionar nova Turma</strong>, seleccione a escola, classe/curso, ano lectivo, capacidade máxima e o docente responsável. O sistema adiciona automaticamente o sufixo da classe ao nome da turma para evitar ambiguidades.</p>
      <h3>Passo 3: Associar Disciplinas / Cadeiras</h3>
      <p>Em <strong>Académico &gt; Disciplinas</strong> (ou Cadeiras/Módulos), cadastre cada unidade curricular vinculando-a à turma, ao docente, ao dia da semana, horário e sala de aula. Estas informações alimentam imediatamente a grade do Calendário, a Assiduidade e as Pautas.</p>
    `,
  },

  // 6. PAUTAS, NOTAS E CALENDÁRIO ESCOLAR
  {
    id: 'faqart_tenant_pautas_faq_1',
    categoria_id: 'faqcat_tenant_pautas',
    tipo: 'faq',
    titulo: 'Qual a diferença entre guardar uma pauta em Rascunho e publicar a Pauta?',
    pergunta: 'Qual a diferença entre guardar uma pauta em Rascunho e publicar a Pauta?',
    prioridade: 96,
    palavras_chave: ['pauta', 'rascunho', 'publicar pauta', 'notas', 'visibilidade aluno'],
    resposta_html: `
      <p>O estado da pauta controla quem pode visualizar as notas lançadas e se o registo já está consolidado:</p>
      <ul>
        <li><strong>Rascunho:</strong> as notas ficam guardadas no sistema para revisão interna do docente ou direcção pedagógica, mas ainda não são apresentadas aos estudantes e encarregados como pauta final oficial.</li>
        <li><strong>Publicado:</strong> a pauta torna-se oficial, fica visível na <strong>Pauta Geral</strong> e nos portais dos estudantes/encarregados e passa a contabilizar nos relatórios estatísticos de aproveitamento.</li>
      </ul>
      <p>Caso seja necessária alguma correcção após a publicação, o sistema permite solicitar ou efectuar revisão com registo de auditoria.</p>
    `,
  },
  {
    id: 'faqart_tenant_pautas_faq_2',
    categoria_id: 'faqcat_tenant_pautas',
    tipo: 'faq',
    titulo: 'Como funciona o cálculo automático de médias na Pauta e na Pauta Geral?',
    pergunta: 'Como funciona o cálculo automático de médias na Pauta e na Pauta Geral?',
    prioridade: 89,
    palavras_chave: ['pauta geral', 'media', 'aprovado', 'reprovado', 'admitido', 'exame', 'calculo'],
    resposta_html: `
      <p>Ao introduzir as notas das avaliações (testes, frequências, trabalhos práticos ou módulos) em <strong>Lançamento (Notas)</strong>, o SGE calcula automaticamente a média parcial e a média final segundo a escala e os mínimos configurados em <strong>Configurações &gt; Pautas &amp; Avaliações</strong>.</p>
      <p>Na <strong>Pauta Geral</strong>, a direcção e os docentes visualizam o quadro consolidado de todas as disciplinas da turma com filtros por escola, turma, trimestre/semestre e opção de impressão oficial.</p>
    `,
  },
  {
    id: 'faqart_tenant_pautas_faq_3',
    categoria_id: 'faqcat_tenant_pautas',
    tipo: 'faq',
    titulo: 'Como sincronizar feriados nacionais e gerir horários no Calendário Escolar?',
    pergunta: 'Como sincronizar feriados nacionais e gerir horários no Calendário Escolar?',
    prioridade: 83,
    palavras_chave: ['calendario', 'feriados', 'ferias', 'grade horaria', 'exames', 'intervalos'],
    resposta_html: `
      <p>O módulo <strong>Calendário &amp; Horários</strong> organiza-se em quatro visões principais: <strong>Grade Horária</strong>, <strong>Férias</strong>, <strong>Feriados</strong> e <strong>Exames</strong>.</p>
      <ul>
        <li>Em <strong>Configurações &gt; Geral &amp; Institucional</strong> ou directamente nos feriados do calendário, pode seleccionar o país da instituição (ex.: Moçambique) para sincronizar os feriados nacionais oficiais do ano.</li>
        <li>Os intervalos e recreios dos turnos são configurados em <strong>Configurações &gt; Calendário &amp; Horários</strong> sem conflitos de sobreposição.</li>
      </ul>
    `,
  },
  {
    id: 'faqart_tenant_pautas_art_1',
    categoria_id: 'faqcat_tenant_pautas',
    tipo: 'artigo_tutorial',
    titulo: 'Guia Completo de Pautas: Lançamento Individual, Importação em Lote e Impressão',
    pergunta: 'Como lançar notas manualmente, importar ficheiros de pautas e imprimir mapas oficiais?',
    prioridade: 92,
    palavras_chave: ['lancar notas', 'importar pauta', 'imprimir pauta', 'exame', 'recuperacao'],
    resposta_html: `
      <h3>1. Lançamento individual ou por disciplina</h3>
      <ol>
        <li>Aceda a <strong>Académico &gt; Lançamento (Notas)</strong> e clique em <strong>Lançar Avaliação</strong>.</li>
        <li>Seleccione a escola, o estudante, a disciplina/cadeira e o período (Trimestre, Semestre ou Módulo).</li>
        <li>Introduza as notas obtidas; o sistema calcula a média e sugere o estado académico (Admitido, Aprovado, Recuperação ou Reprovado).</li>
      </ol>
      <h3>2. Importação em lote</h3>
      <p>Para turmas extensas, utilize o botão <strong>Importar Dados</strong> para carregar classificações em bloco a partir de folha de cálculo seguindo o modelo indicado.</p>
      <h3>3. Revisão, Publicação e Pauta Geral</h3>
      <p>Após validar todas as notas, altere o estado para <strong>Publicado</strong>. Consulte depois <strong>Académico &gt; Pauta Geral</strong> para visualizar o mapa completo da turma e utilizar <strong>Imprimir Pauta</strong> com cabeçalho e rodapé oficiais da instituição.</p>
    `,
  },

  // 7. ASSIDUIDADE, FALTAS E PRESENÇAS
  {
    id: 'faqart_tenant_assiduidade_faq_1',
    categoria_id: 'faqcat_tenant_assiduidade',
    tipo: 'faq',
    titulo: 'Por que razão um estudante ou docente não aparece na lista de assiduidade do dia?',
    pergunta: 'Por que razão um estudante ou docente não aparece na lista de assiduidade do dia?',
    prioridade: 90,
    palavras_chave: ['assiduidade', 'nao aparece', 'lista chamada', 'horario', 'turma', 'filtro'],
    resposta_html: `
      <p>O módulo <strong>Controle de Assiduidade</strong> cruza a data seleccionada, o turno e os horários das disciplinas agendadas:</p>
      <ul>
        <li><strong>Estudantes:</strong> o estudante deve estar <strong>activo</strong>, associado a uma <strong>turma</strong>, e essa turma deve ter pelo menos uma aula/disciplina programada para o dia da semana e turno filtrados.</li>
        <li><strong>Docentes:</strong> o docente deve estar atribuído a uma aula agendada para aquele dia e turno.</li>
        <li>Verifique também se o filtro de <strong>Escola</strong> ou de <strong>Período (Manhã/Tarde/Noite)</strong> está definido para "Todos" ou para o turno correcto.</li>
      </ul>
    `,
  },
  {
    id: 'faqart_tenant_assiduidade_faq_2',
    categoria_id: 'faqcat_tenant_assiduidade',
    tipo: 'faq',
    titulo: 'Como validar presenças com QR Code ou através de chamada manual?',
    pergunta: 'Como validar presenças com QR Code ou através de chamada manual?',
    prioridade: 86,
    palavras_chave: ['validar presenca', 'qr code', 'câmara', 'falta', 'justificativa'],
    resposta_html: `
      <p>Utilizadores com permissão de validação (Administradores, Directores e Docentes) têm duas formas rápidas de registar presenças:</p>
      <ol>
        <li><strong>Validação por QR Code:</strong> clique em <strong>Validar Presença</strong> para abrir o leitor de câmara ou validação por token do estudante. A leitura regista data, hora exacta, escola e turno automaticamente.</li>
        <li><strong>Chamada Manual / Faltas:</strong> na grelha diária de assiduidade, marque presença, atraso ou falta (com opção de registar justificativa). Quando um aluno acumula faltas injustificadas, os alertas configurados podem notificar automaticamente o encarregado.</li>
      </ol>
    `,
  },
  {
    id: 'faqart_tenant_assiduidade_art_1',
    categoria_id: 'faqcat_tenant_assiduidade',
    tipo: 'artigo_tutorial',
    titulo: 'Manual de Assiduidade: Turnos, Tolerâncias, QR Code e Alertas aos Encarregados',
    pergunta: 'Como configurar e operar o controlo diário de presenças para estudantes e docentes?',
    prioridade: 88,
    palavras_chave: ['manual assiduidade', 'presencas', 'faltas', 'tolerancia', 'encarregado'],
    resposta_html: `
      <h3>1. Pré-requisitos de funcionamento</h3>
      <p>Confirme em <strong>Estrutura &gt; Escolas</strong> que a opção <strong>Controlar Assiduidade</strong> está activa com as horas de tolerância por turno, e em <strong>Académico &gt; Disciplinas</strong> que cada turma tem o dia da semana e horário preenchidos.</p>
      <h3>2. Registo diário de presenças</h3>
      <p>Em <strong>Académico &gt; Controle de Assiduidade</strong>, escolha a data, a escola e o turno. Utilize o modal de leitura QR ou os botões directos na listagem para confirmar entradas de estudantes e docentes.</p>
      <h3>3. Regras de frequência mínima e alertas</h3>
      <p>Em <strong>Configurações &gt; Frequência &amp; Assiduidade</strong> defina a percentagem mínima de presença obrigatória e os prazos de justificação. Em <strong>Notificações</strong> pode activar o envio automático de aviso ao encarregado de educação sempre que ocorrer falta injustificada.</p>
    `,
  },

  // 8. BIBLIOTECA DIGITAL E ACERVO
  {
    id: 'faqart_tenant_biblioteca_faq_1',
    categoria_id: 'faqcat_tenant_biblioteca',
    tipo: 'faq',
    titulo: 'Quem pode ler online ou descarregar ficheiros PDF na Biblioteca Digital?',
    pergunta: 'Quem pode ler online ou descarregar ficheiros PDF na Biblioteca Digital?',
    prioridade: 85,
    palavras_chave: ['biblioteca digital', 'pdf', 'ler online', 'descarregar', 'permissoes biblioteca'],
    resposta_html: `
      <p>As permissões da Biblioteca Digital são controladas por perfil dentro do próprio módulo e também através das permissões globais:</p>
      <ul>
        <li>Administradores podem configurar se grupos como <strong>Estudantes</strong> ou <strong>Docentes</strong> têm autorização para <em>ler online</em> no visualizador PDF interno, <em>descarregar o ficheiro</em> e visualizar todas as edições.</li>
        <li>A leitura online regista automaticamente o histórico de leitura, facilitando o acompanhamento académico.</li>
      </ul>
    `,
  },
  {
    id: 'faqart_tenant_biblioteca_faq_2',
    categoria_id: 'faqcat_tenant_biblioteca',
    tipo: 'faq',
    titulo: 'Como funciona o registo de reservas e empréstimos de livros?',
    pergunta: 'Como funciona o registo de reservas e empréstimos de livros?',
    prioridade: 80,
    palavras_chave: ['reservas', 'emprestimos', 'livros', 'prazos', 'devolucao', 'biblioteca'],
    resposta_html: `
      <p>Para além do acervo digital, o módulo permite gerir exemplares físicos e solicitações de empréstimo:</p>
      <ol>
        <li>Localize o título no catálogo através da pesquisa por autor, título, categoria ou escola.</li>
        <li>Clique em <strong>Reservar ou Emprestar</strong> para solicitar o exemplar ou registar a entrega ao leitor.</li>
        <li>Os prazos máximos de empréstimo, limites de livros simultâneos e eventuais regras de atraso são definidos em <strong>Configurações &gt; Biblioteca Escolar</strong>.</li>
      </ol>
    `,
  },
  {
    id: 'faqart_tenant_biblioteca_art_1',
    categoria_id: 'faqcat_tenant_biblioteca',
    tipo: 'artigo_tutorial',
    titulo: 'Guia da Biblioteca Digital: Catalogação de Livros, Edições e Leitor PDF Interno',
    pergunta: 'Como cadastrar obras digitais, anexar ficheiros PDF e configurar permissões de leitura?',
    prioridade: 84,
    palavras_chave: ['catalogar livros', 'edicoes', 'leitor pdf', 'acervo digital', 'biblioteca'],
    resposta_html: `
      <h3>1. Adicionar um novo livro ao acervo</h3>
      <p>Em <strong>Académico &gt; Biblioteca Digital</strong>, utilizadores com permissão de criação podem cadastrar uma nova obra indicando título, autor, categoria temática, escola associada, capa (comprimida automaticamente) e resumo.</p>
      <h3>2. Carregar ficheiro PDF e gerir edições</h3>
      <p>Pode anexar o documento PDF da obra e registar múltiplas <strong>Edições</strong> (ex.: 1ª Edição revista, Edição 2026) mantendo o histórico organizado num único título.</p>
      <h3>3. Leitura segura e avaliações</h3>
      <p>Ao clicar em <strong>Abrir / Ler agora</strong>, o livro abre no <strong>Visualizador PDF Interno</strong> do SGE sem sair da plataforma. Os leitores podem também atribuir classificação por estrelas e comentários para recomendar obras relevantes à comunidade escolar.</p>
    `,
  },

  // 9. UTILIZADORES, PERMISSÕES, FORMULÁRIOS E CONFIGURAÇÕES
  {
    id: 'faqart_tenant_admin_faq_1',
    categoria_id: 'faqcat_tenant_admin',
    tipo: 'faq',
    titulo: 'Como conceder ou restringir permissões por módulo para cada grupo de utilizadores?',
    pergunta: 'Como conceder ou restringir permissões por módulo para cada grupo de utilizadores?',
    prioridade: 91,
    palavras_chave: ['permissoes globais', 'acessos', 'visualizar', 'criar', 'editar', 'excluir', 'perfis'],
    resposta_html: `
      <p>O controlo de acesso no tenant opera em dois níveis complementares:</p>
      <ul>
        <li><strong>Permissões Globais (Administração &gt; Permissões Globais):</strong> define regras padrão por categoria de utilizador (ex.: Professores, Estudantes, Encarregados, Secretaria), permitindo activar ou bloquear o módulo e cada acção granular (<em>Visualizar, Criar, Editar, Excluir</em>).</li>
        <li><strong>Permissões Individuais (Administração &gt; Utilizadores):</strong> permite ajustar excepções directamente na conta de um utilizador específico ou redefinir/bloquear o seu acesso.</li>
      </ul>
    `,
  },
  {
    id: 'faqart_tenant_admin_faq_2',
    categoria_id: 'faqcat_tenant_admin',
    tipo: 'faq',
    titulo: 'O que acontece quando crio um utilizador ou redefino uma palavra-passe temporária?',
    pergunta: 'O que acontece quando crio um utilizador ou redefino uma palavra-passe temporária?',
    prioridade: 87,
    palavras_chave: ['utilizadores', 'palavra-passe', 'senha temporaria', 'redefinir', 'primeiro acesso', 'bloquear'],
    resposta_html: `
      <p>Sempre que uma conta é criada com senha temporária ou passa por redefinição administrativa em <strong>Administração &gt; Utilizadores</strong>, o sistema activa o indicador de alteração obrigatória.</p>
      <p>No início de sessão seguinte, o utilizador é encaminhado automaticamente para o ecrã de definição da sua nova palavra-passe pessoal de acordo com a política de segurança activa, garantindo que ninguém além do próprio conhece a credencial definitiva.</p>
    `,
  },
  {
    id: 'faqart_tenant_admin_faq_3',
    categoria_id: 'faqcat_tenant_admin',
    tipo: 'faq',
    titulo: 'Como adicionar campos personalizados aos formulários de Escolas, Docentes e Estudantes?',
    pergunta: 'Como adicionar campos personalizados aos formulários de Escolas, Docentes e Estudantes?',
    prioridade: 82,
    palavras_chave: ['formularios customizados', 'campos personalizados', 'arrastar e soltar', 'cadastro'],
    resposta_html: `
      <p>Aceda a <strong>Administração &gt; Configurações</strong> e seleccione a secção <strong>Formulários customizados</strong>.</p>
      <ol>
        <li>Escolha a entidade de destino (<strong>Escolas</strong>, <strong>Docentes</strong> ou <strong>Estudantes</strong>).</li>
        <li>Adicione novos campos (texto, número, data, selecção, caixa de verificação) e defina se são obrigatórios.</li>
        <li>Reorganize a ordem dos campos por arrastar e soltar e guarde.</li>
      </ol>
      <p>Os novos campos passam imediatamente a surgir nos respectivos formulários de cadastro do tenant.</p>
    `,
  },
  {
    id: 'faqart_tenant_admin_art_1',
    categoria_id: 'faqcat_tenant_admin',
    tipo: 'artigo_tutorial',
    titulo: 'Administração do Tenant: Utilizadores, Notificações e 14 Secções de Configuração',
    pergunta: 'Visão completa de todas as configurações administrativas, financeiras, SMTP, notificações e segurança do tenant.',
    prioridade: 90,
    palavras_chave: ['configuracoes', 'smtp', 'financeiro', 'm-pesa', 'e-mola', 'notificacoes', 'backup', 'seguranca'],
    resposta_html: `
      <h3>1. Painel de Configurações por Secções</h3>
      <p>Em <strong>Administração &gt; Configurações</strong>, utilize a pesquisa rápida lateral para navegar pelas 14 áreas de parametrização da instituição:</p>
      <ul>
        <li><strong>Geral &amp; Institucional:</strong> nome, logótipo, país, fuso horário, idioma padrão e exportação de cópia de segurança (Backup).</li>
        <li><strong>Pautas, Calendário e Assiduidade:</strong> escalas de avaliação, médias mínimas, duração das aulas, intervalos/recreios e limites de faltas.</li>
        <li><strong>Financeiro &amp; Facturação:</strong> moeda padrão, propina base, métodos aceites (M-Pesa, E-Mola, Transferência Bancária, Dinheiro), IVA e juros de mora.</li>
        <li><strong>Formulários Customizados, Documentos Oficiais e Biblioteca:</strong> personalização de campos, cabeçalhos/rodapés de certificados e regras de empréstimo.</li>
        <li><strong>SMTP, Comunicados e Segurança:</strong> servidor de e-mail próprio da escola, canais de notificação, política de palavras-passe e tempo de expiração de sessão.</li>
      </ul>
      <h3>2. Gestão de Regras de Notificações</h3>
      <p>No menu <strong>Comunicação &gt; Notificações</strong>, configure quais eventos (novos cadastros, alteração de notas, falta injustificada, aproveitamento crítico ou tentativas de acesso) disparam alertas por e-mail e no sino do sistema, e escolha os perfis destinatários.</p>
    `,
  },

  // 10. CENTRO DE AJUDA E SOLICITAÇÕES DE SUPORTE
  {
    id: 'faqart_tenant_suporte_faq_1',
    categoria_id: 'faqcat_tenant_suporte',
    tipo: 'faq',
    titulo: 'Quando devo consultar o Centro de Ajuda antes de abrir uma Solicitação de Suporte?',
    pergunta: 'Quando devo consultar o Centro de Ajuda antes de abrir uma Solicitação de Suporte?',
    prioridade: 93,
    palavras_chave: ['centro de ajuda', 'faq', 'suporte', 'duvidas', 'pesquisa'],
    resposta_html: `
      <p>Recomendamos pesquisar primeiro no <strong>Centro de Ajuda (FAQ)</strong> por palavra-chave ou filtrar pela categoria do módulo onde está a trabalhar (por exemplo, <em>Pautas</em>, <em>Estudantes</em> ou <em>Assiduidade</em>).</p>
      <p>A maioria das dúvidas operacionais — como turmas lotadas, estados de pauta ou regras de assiduidade — tem resposta imediata nos artigos e tutoriais publicados. Caso o problema persista ou envolva uma verificação técnica na conta, clique em <strong>Abrir Solicitação de Suporte</strong> no topo do Centro de Ajuda.</p>
    `,
  },
  {
    id: 'faqart_tenant_suporte_faq_2',
    categoria_id: 'faqcat_tenant_suporte',
    tipo: 'faq',
    titulo: 'Como acompanhar, responder e avaliar uma Solicitação de Suporte?',
    pergunta: 'Como acompanhar, responder e avaliar uma Solicitação de Suporte?',
    prioridade: 86,
    palavras_chave: ['ticket', 'solicitacao de suporte', 'sla', 'anexo', 'reabrir', 'avaliar'],
    resposta_html: `
      <p>Em <strong>Comunicação &gt; Solicitações de Suporte</strong> pode gerir todo o ciclo do seu pedido:</p>
      <ul>
        <li><strong>Estados do ticket:</strong> acompanhe se o pedido está <em>Aberto</em>, <em>Em Atendimento</em>, <em>Pendente</em> ou <em>Resolvido</em>.</li>
        <li><strong>Conversação e Anexos:</strong> responda na linha temporal do ticket e anexe capturas de ecrã ou PDFs para acelerar o diagnóstico.</li>
        <li><strong>Avaliação e Reabertura:</strong> após a resolução, pode atribuir uma classificação por estrelas e comentário ao atendimento ou reabrir o ticket caso a questão não tenha ficado totalmente resolvida.</li>
      </ul>
    `,
  },
  {
    id: 'faqart_tenant_suporte_art_1',
    categoria_id: 'faqcat_tenant_suporte',
    tipo: 'artigo_tutorial',
    titulo: 'Guia de Atendimento: Como Abrir Tickets Eficazes e Acompanhar Respostas',
    pergunta: 'Boas práticas para abrir solicitações de suporte rápidas e obter resolução eficiente.',
    prioridade: 89,
    palavras_chave: ['abrir ticket', 'suporte tecnico', 'boas praticas', 'anexos', 'departamento'],
    resposta_html: `
      <h3>1. Antes de abrir o pedido</h3>
      <p>Confirme no <strong>Centro de Ajuda (FAQ)</strong> se existe um guia para o módulo em causa e anote o nome exacto do ecrã (ex.: <em>Lançamento de Pautas</em>, <em>Controle de Assiduidade</em>, <em>Processo Individual</em>).</p>
      <h3>2. Preencher a solicitação com clareza</h3>
      <ol>
        <li>Aceda a <strong>Comunicação &gt; Solicitações de Suporte</strong> e clique em <strong>Nova Solicitação</strong>.</li>
        <li>Indique um <strong>Assunto</strong> objectivo, seleccione a <strong>Categoria</strong>, o <strong>Departamento</strong> e a <strong>Prioridade</strong> adequada ao impacto na instituição.</li>
        <li>Descreva o passo a passo que originou a dúvida ou erro e anexe uma imagem ou documento PDF comprovativo.</li>
      </ol>
      <h3>3. Acompanhamento e resposta inteligente</h3>
      <p>Dependendo da configuração da equipa de suporte, o seu ticket pode receber uma orientação inicial imediata baseada na nossa Base de Conhecimento ou ser encaminhado directamente para um agente responsável dentro do prazo de SLA definido.</p>
    `,
  },
];

let inFlightSeedPromise: Promise<{
  categoriesCreated: number;
  articlesCreated: number;
  skippedExisting: number;
  totalCatalogCategories: number;
  totalCatalogArticles: number;
}> | null = null;

export async function seedTenantFaqCatalog(options?: {
  overwriteExisting?: boolean;
  actor?: AuthenticatedUser;
}): Promise<{
  categoriesCreated: number;
  articlesCreated: number;
  skippedExisting: number;
  totalCatalogCategories: number;
  totalCatalogArticles: number;
}> {
  const db = getFirestoreInstance();
  const overwrite = Boolean(options?.overwriteExisting);
  const nowIso = new Date().toISOString();

  const actorUid = options?.actor?.uid || 'system_faq_catalog';
  const actorEmail = options?.actor?.email || 'sistema@sge.edu.mz';
  const actorName = 'Base de Conhecimento SGE';

  let categoriesCreated = 0;
  let articlesCreated = 0;
  let skippedExisting = 0;

  const catNameById = new Map<string, string>();
  for (const catDef of TENANT_FAQ_SEED_CATEGORIES) {
    catNameById.set(catDef.id, catDef.nome);
    const catRef = db.collection(FAQ_CATEGORIES_COL).doc(catDef.id);
    const existingSnap = await catRef.get();

    if (existingSnap.exists && !overwrite) {
      skippedExisting += 1;
      continue;
    }

    const existingData = existingSnap.exists ? existingSnap.data() || {} : {};
    const categoryDoc: FaqCategory = {
      id: catDef.id,
      tenant_id: 'global',
      nome: catDef.nome,
      slug: slugify(catDef.nome),
      descricao: catDef.descricao,
      ordem: catDef.ordem,
      ativo: true,
      visibilidade_padrao: 'todos',
      artigos_count: Number(existingData.artigos_count || 0),
      created_at: String(existingData.created_at || nowIso),
      updated_at: nowIso,
      created_by: String(existingData.created_by || actorEmail),
      updated_by: actorEmail,
    };

    await catRef.set(categoryDoc, { merge: overwrite });
    categoriesCreated += 1;
  }

  for (const artDef of TENANT_FAQ_SEED_ARTICLES) {
    const artRef = db.collection(FAQ_ARTICLES_COL).doc(artDef.id);
    const existingSnap = await artRef.get();

    if (existingSnap.exists && !overwrite) {
      skippedExisting += 1;
      continue;
    }

    const sanitizedHtml = sanitizeRichTextHtml(artDef.resposta_html);
    const plainText = extractPlainText(sanitizedHtml);
    const existingData = existingSnap.exists ? existingSnap.data() || {} : {};

    const articleDoc: FaqArticle = {
      id: artDef.id,
      tenant_id: 'global',
      tipo: artDef.tipo,
      titulo: artDef.titulo.trim(),
      pergunta: artDef.pergunta.trim(),
      resposta_html: sanitizedHtml,
      resposta_texto: plainText,
      categoria_id: artDef.categoria_id,
      categoria_nome: catNameById.get(artDef.categoria_id) || '',
      palavras_chave: artDef.palavras_chave,
      anexos: Array.isArray(existingData.anexos) ? existingData.anexos : [],
      estado: 'publicado',
      prioridade: artDef.prioridade,
      visibilidade: 'todos' as FaqVisibilidade,
      utilizavel_ia: true,
      visualizacoes: Number(existingData.visualizacoes || 0),
      autor_id: String(existingData.autor_id || actorUid),
      autor_nome: String(existingData.autor_nome || actorName),
      autor_email: String(existingData.autor_email || actorEmail),
      publicado_em: String(existingData.publicado_em || nowIso),
      historico_alteracoes: Array.isArray(existingData.historico_alteracoes)
        ? existingData.historico_alteracoes
        : [
            {
              versao: 1,
              data: nowIso,
              autor_id: actorUid,
              autor_nome: actorName,
              autor_email: actorEmail,
              nota: 'Publicação inicial da base de conhecimento para módulos de tenant.',
              alteracoes: [],
            },
          ],
      created_at: String(existingData.created_at || nowIso),
      updated_at: nowIso,
      updated_by: actorEmail,
    };

    await artRef.set(articleDoc, { merge: overwrite });
    articlesCreated += 1;
  }

  // Sincronizar contagem real de artigos em cada categoria semeada
  if (categoriesCreated > 0 || articlesCreated > 0) {
    try {
      const allArtsSnap = await db.collection(FAQ_ARTICLES_COL).get();
      const countMap = new Map<string, number>();
      for (const docSnap of allArtsSnap.docs) {
        const d = docSnap.data() || {};
        const cid = String(d.categoria_id || '');
        if (cid) {
          countMap.set(cid, (countMap.get(cid) || 0) + 1);
        }
      }
      for (const catDef of TENANT_FAQ_SEED_CATEGORIES) {
        await db.collection(FAQ_CATEGORIES_COL).doc(catDef.id).update({
          artigos_count: countMap.get(catDef.id) || 0,
        });
      }
    } catch {
      // listFaqCategories e listPublicFaqCategories já recalculam dinamicamente
    }

    if (options?.actor) {
      await recordAuditLog({
        actor_id: options.actor.uid,
        actor_email: options.actor.email,
        actor_role: options.actor.role,
        action: 'create',
        entity: 'faq_catalog_seed',
        entity_id: 'tenant_modules_v1',
        tenant_id: 'global',
        after_state: { categoriesCreated, articlesCreated, skippedExisting, overwrite },
      });
    }
  }

  return {
    categoriesCreated,
    articlesCreated,
    skippedExisting,
    totalCatalogCategories: TENANT_FAQ_SEED_CATEGORIES.length,
    totalCatalogArticles: TENANT_FAQ_SEED_ARTICLES.length,
  };
}

export async function ensureTenantFaqCatalogSeeded(): Promise<{
  categoriesCreated: number;
  articlesCreated: number;
  skippedExisting: number;
  totalCatalogCategories: number;
  totalCatalogArticles: number;
}> {
  if (!inFlightSeedPromise) {
    inFlightSeedPromise = (async () => {
      try {
        const db = getFirestoreInstance();
        const firstCat = TENANT_FAQ_SEED_CATEGORIES[0];
        const lastArt = TENANT_FAQ_SEED_ARTICLES[TENANT_FAQ_SEED_ARTICLES.length - 1];
        const [catSnap, artSnap] = await Promise.all([
          db.collection(FAQ_CATEGORIES_COL).doc(firstCat.id).get(),
          db.collection(FAQ_ARTICLES_COL).doc(lastArt.id).get(),
        ]);

        if (catSnap.exists && artSnap.exists) {
          return {
            categoriesCreated: 0,
            articlesCreated: 0,
            skippedExisting: TENANT_FAQ_SEED_CATEGORIES.length + TENANT_FAQ_SEED_ARTICLES.length,
            totalCatalogCategories: TENANT_FAQ_SEED_CATEGORIES.length,
            totalCatalogArticles: TENANT_FAQ_SEED_ARTICLES.length,
          };
        }

        return await seedTenantFaqCatalog({ overwriteExisting: false });
      } finally {
        inFlightSeedPromise = null;
      }
    })();
  }
  return inFlightSeedPromise;
}
