import React from 'react';
import {
  Bell,
  BookOpen,
  Bot,
  Calendar,
  CheckSquare,
  Clock,
  Code2,
  Cpu,
  Database,
  FileInput,
  FileText,
  Filter,
  GitBranch,
  GitMerge,
  Globe,
  History,
  Mail,
  MessageSquare,
  Play,
  Plug,
  PlusSquare,
  Repeat,
  Search,
  Send,
  Share2,
  Sliders,
  StickyNote,
  Table,
  Tags,
  Ticket,
  Timer,
  UserCheck,
  Webhook,
  Workflow,
  ScanText,
} from 'lucide-react';
import type { WorkflowNodeCatalogItem } from '../../../shared/workflowCatalog';

interface WorkflowIconProps {
  iconKey?: WorkflowNodeCatalogItem['iconKey'];
  className?: string;
}

export const WorkflowIcon: React.FC<WorkflowIconProps> = ({ iconKey, className = 'w-4 h-4' }) => {
  switch (iconKey) {
    case 'ticket':
      return <Ticket className={className} />;
    case 'webhook':
      return <Webhook className={className} />;
    case 'clock':
      return <Clock className={className} />;
    case 'form':
      return <FileInput className={className} />;
    case 'mail':
      return <Mail className={className} />;
    case 'play':
      return <Play className={className} />;
    case 'git_branch':
      return <GitBranch className={className} />;
    case 'route':
      return <Share2 className={className} />;
    case 'git_merge':
      return <GitMerge className={className} />;
    case 'timer':
      return <Timer className={className} />;
    case 'repeat':
      return <Repeat className={className} />;
    case 'filter':
      return <Filter className={className} />;
    case 'bot':
      return <Bot className={className} />;
    case 'cpu':
      return <Cpu className={className} />;
    case 'history':
      return <History className={className} />;
    case 'tags':
      return <Tags className={className} />;
    case 'scan_text':
      return <ScanText className={className} />;
    case 'file_text':
      return <FileText className={className} />;
    case 'book':
      return <BookOpen className={className} />;
    case 'database':
      return <Database className={className} />;
    case 'search':
      return <Search className={className} />;
    case 'send':
      return <Send className={className} />;
    case 'user_check':
      return <UserCheck className={className} />;
    case 'plus_square':
      return <PlusSquare className={className} />;
    case 'ticket_check':
      return <CheckSquare className={className} />;
    case 'bell':
      return <Bell className={className} />;
    case 'message_square':
      return <MessageSquare className={className} />;
    case 'globe':
      return <Globe className={className} />;
    case 'plug':
      return <Plug className={className} />;
    case 'table':
      return <Table className={className} />;
    case 'workflow':
      return <Workflow className={className} />;
    case 'code':
      return <Code2 className={className} />;
    case 'sliders':
      return <Sliders className={className} />;
    case 'calendar':
      return <Calendar className={className} />;
    case 'sticky_note':
      return <StickyNote className={className} />;
    default:
      return <Workflow className={className} />;
  }
};
