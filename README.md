# Bot Entregador

> Plataforma web de gestão logística para importar romaneios, otimizar rotas, acompanhar entregas e compartilhar instruções com entregadores pelo WhatsApp.

[![Status](https://img.shields.io/badge/status-em%20produção-brightgreen)](https://entregas.henriquedejesus.dev)
[![Backend](https://img.shields.io/badge/backend-FastAPI-009688)](https://fastapi.tiangolo.com/)
[![Frontend](https://img.shields.io/badge/frontend-React%20%2B%20Vite-61dafb)](https://react.dev/)
[![Banco](https://img.shields.io/badge/banco-PostgreSQL-336791)](https://www.postgresql.org/)
[![Deploy](https://img.shields.io/badge/deploy-pvserver%20%2B%20Cloudflare-orange)](README_SERVER.md)

## Visão geral

O Bot Entregador transforma romaneios em rotas operacionais:

1. O administrador acessa o painel web.
2. Importa PDF, CSV, Excel ou texto.
3. O sistema interpreta e geocodifica os endereços.
4. As entregas são divididas e ordenadas por rota.
5. Cada rota é atribuída a um entregador.
6. O sistema gera uma página pública temporária com mapa, endereços, Excel e PDF.
7. O administrador abre o WhatsApp com uma mensagem pronta contendo o link da rota.

O Telegram deixou de ser obrigatório. Ele permanece como integração opcional para instalações que ainda possuam um bot válido.

## Acesso em produção

- **Aplicação:** <https://entregas.henriquedejesus.dev>
- **Health check:** `https://entregas.henriquedejesus.dev/api/ping`
- **Repositório:** <https://github.com/henrique-jfp/BotEntregador>

O painel administrativo exige login. Os links individuais de rota são públicos somente para quem possui o token e têm validade limitada.

## Modelo de acesso

### Administrador

O administrador possui acesso ao painel após autenticação própria:

- dashboard;
- importação e análise de romaneios;
- roteirização;
- mapa em tempo real;
- separação e scanner;
- gestão de equipe;
- histórico e relatórios;
- geração de links e compartilhamento pelo WhatsApp.

As credenciais são configuradas por variáveis de ambiente. A senha não deve ser colocada no código, no README ou no Git.

### Entregador

O entregador não precisa de conta, Telegram ou acesso ao painel. Ele é cadastrado apenas com:

- nome;
- telefone do WhatsApp;
- status ativo/inativo;
- dados operacionais.

Depois que a rota é gerada, o administrador compartilha um link individual. A página da rota apresenta:

- mapa;
- sequência das paradas;
- endereços;
- dados dos pacotes;
- botão para abrir cada parada no Google Maps;
- download do romaneio em Excel;
- download do romaneio em PDF.

O WhatsApp é aberto com a mensagem preenchida, mas o envio final depende da confirmação do usuário no WhatsApp. O link `wa.me` não permite anexar automaticamente um arquivo `.xlsx`.

## Ciclo diário: sessão e rotas

Uma **sessão** representa o dia/período de trabalho e permanece aberta mesmo
quando uma rota termina. Uma **rota** representa apenas uma carga atribuída a
um entregador; várias rotas podem ser executadas na mesma sessão.

1. O administrador inicia ou reutiliza a sessão do dia e importa um romaneio.
2. O sistema otimiza, divide e atribui a primeira rota.
3. A aba **Separação** é opcional: ao bipar todos os pacotes, ela é limpa e
   fica pronta para uma nova carga. A separação não bloqueia as entregas nem
   encerra a sessão.
4. O entregador usa o link público para registrar cada parada como **entregue**,
   **insucesso** ou **devolvida**. Qualquer um desses estados é uma baixa
   resolvida.
5. Quando todas as baixas da rota têm um desfecho, somente essa rota passa para
   **completa** e sai das visões ativas. A sessão continua aberta.
6. O administrador pode importar e roteirizar outro romaneio no mesmo dia. As
   rotas concluídas continuam no histórico e não são misturadas à nova carga.
7. O dashboard mantém o acumulado do dia, separando rotas abertas de rotas
   concluídas. O fechamento definitivo da sessão é uma operação independente,
   posterior, quando o dia realmente terminar.

## Funcionalidades

### Importação de romaneios

Formatos suportados:

- PDF com texto ou OCR;
- CSV;
- Excel (`.xlsx` e `.xls`, conforme parser);
- Shopee;
- texto com um endereço por linha;
- entrada manual pelo painel.

O pipeline tenta normalizar endereço, CEP, bairro, número e complemento antes da geocodificação.

### Geocodificação

A cascata utiliza cache e provedores externos em sequência:

1. cache local ou PostgreSQL;
2. LocationIQ;
3. Geoapify;
4. OpenStreetMap/Nominatim;
5. Google Maps, quando configurado como fallback.

As chaves são opcionais conforme os provedores utilizados. Respeite os limites de uso de cada serviço.

### Otimização e divisão de rotas

- clustering geográfico;
- setores radiais;
- balanceamento por quantidade de pacotes;
- sequência otimizada;
- suporte a OR-Tools, OSRM e OpenRouteService conforme configuração;
- cálculo de distância e tempo estimados;
- agrupamento de vários pacotes na mesma parada;
- cores por rota.

### Mapa em tempo real

O painel administrativo utiliza WebSocket para atualizar:

- status das entregas;
- progresso por rota;
- posição e situação das paradas;
- conexão e reconexão automática.

### Separação e modo offline

O scanner aceita câmera ou leitor USB compatível. Quando a conexão cai, os eventos são armazenados localmente pelo navegador e sincronizados quando a conexão retorna.

### Compartilhamento de rota

Ao gerar uma rota pública, o backend cria um token assinado e temporário. A página segue este formato:

```text
/public/deliverer/<token>
```

Downloads associados:

```text
/api/deliverer/public-route/<token>/excel
/api/deliverer/public-route/<token>/pdf
```

Os arquivos incluem, quando disponíveis:

- ordem da parada;
- ID do pacote;
- endereço;
- bairro;
- CEP;
- prioridade;
- status;
- observações;
- latitude;
- longitude.

O token não deve ser publicado em grupos ou páginas públicas. Quem possuir o link poderá acessar os dados daquela rota até a expiração.

## Arquitetura

```text
┌──────────────────────────────┐
│ React/Vite PWA               │
│ painel admin + página rota   │
└──────────────┬───────────────┘
               │ HTTPS / WebSocket
┌──────────────▼───────────────┐
│ FastAPI                      │
│ autenticação, API e arquivos │
└───────┬───────────┬──────────┘
        │           │
┌───────▼──────┐ ┌──▼────────────────┐
│ PostgreSQL   │ │ serviços externos │
│ sessões e    │ │ geocoding/OSRM    │
│ operações    │ │ Google Maps       │
└──────────────┘ └───────────────────┘
```

Em produção, o serviço roda no `pvserver` na porta `8080`, exposto pelo Cloudflare Tunnel no domínio `entregas.henriquedejesus.dev`.

## Estrutura do projeto

```text
BotEntregador/
├── bot_multidelivery/
│   ├── routers/
│   │   ├── admin.py              # equipe e funções administrativas
│   │   ├── auth.py               # login e sessão administrativa
│   │   ├── deliverer.py          # rotas públicas, links e exports
│   │   ├── romaneio.py           # importação e processamento
│   │   ├── separation.py         # scanner e separação
│   │   └── map_realtime.py       # WebSocket
│   ├── services/                 # geocoding, exportação e logística
│   ├── database.py               # modelos e conexão PostgreSQL
│   ├── models.py                 # modelos de domínio
│   ├── persistence.py            # persistência PostgreSQL/JSON
│   └── session.py                # sessões e rotas em memória
├── webapp/
│   ├── src/
│   │   ├── pages/LoginPage.jsx
│   │   ├── pages/DelivererPublicView.jsx
│   │   ├── components/MapRealtimeView.jsx
│   │   └── TeamView.jsx
│   └── dist/                     # build de produção
├── data/                         # cache e dados locais
├── docs/                         # documentação complementar
├── main_multidelivery.py         # inicialização FastAPI
├── requirements.txt              # dependências Python
├── nixpacks.toml                 # build Railway
├── railway.json                  # configuração Railway
└── .env.example                  # modelo de configuração
```

## Desenvolvimento local

### Pré-requisitos

- Python 3.11 ou superior;
- Node.js 20 ou superior;
- PostgreSQL 15 ou superior;
- Tesseract e dependências do scanner, quando forem utilizar OCR e código de barras.

### Backend

```powershell
git clone https://github.com/henrique-jfp/BotEntregador.git
cd BotEntregador

python -m venv .venv
.venv\Scripts\Activate.ps1

python -m pip install --upgrade pip
pip install -r requirements.txt
```

No Linux/macOS:

```bash
source .venv/bin/activate
```

### Frontend

```powershell
cd webapp
npm install
npm run dev
```

O Vite normalmente inicia em `http://localhost:5173`.

### Executar a aplicação

Em outro terminal, na raiz:

```powershell
python main_multidelivery.py
```

Por padrão, a API utiliza a porta `8080`. Para desenvolvimento com o Telegram desligado:

```env
TELEGRAM_ENABLED=0
TELEGRAM_WEBHOOK_ENABLED=0
```

O frontend de produção pode ser compilado com:

```powershell
cd webapp
npm run build
```

## Configuração de ambiente

Copie `.env.example` para `.env` e preencha os valores reais. Nunca versione `.env`, tokens, senhas, certificados ou arquivos de credenciais.

### Banco e aplicação

```env
DATABASE_URL=postgresql://usuario:senha@localhost:5432/entregador_db
WEBAPP_URL=http://localhost:8080
PORT=8080
ENVIRONMENT=development
DEBUG=False
API_SECRET_KEY=gere-uma-chave-longa-e-aleatoria
```

### Login administrativo

O backend usa usuário e hash PBKDF2:

```env
ADMIN_USERNAME=seu_usuario
ADMIN_PASSWORD_HASH=pbkdf2_sha256$310000$salt_hex$digest_hex
AUTH_SESSION_SECRET=gere-outra-chave-longa-e-aleatoria
```

Não use a senha em texto puro como `ADMIN_PASSWORD`. Gere o hash fora do código e mantenha essas variáveis somente no ambiente do servidor.

### Telegram opcional

O Telegram não é necessário para o fluxo web/WhatsApp:

```env
TELEGRAM_ENABLED=0
TELEGRAM_WEBHOOK_ENABLED=0
```

Para instalações que ainda utilizam bot:

```env
TELEGRAM_ENABLED=1
TELEGRAM_BOT_TOKEN=token-do-bot
TELEGRAM_WEBHOOK_ENABLED=1
TELEGRAM_WEBHOOK_SECRET=segredo-do-webhook
ADMIN_TELEGRAM_ID=123456789
```

Se o token for inválido ou o bot estiver banido, mantenha `TELEGRAM_ENABLED=0` para que a API continue funcionando.

### Geocoding e roteamento

```env
LOCATIONIQ_API_KEY=chave-locationiq
GEOAPIFY_API_KEY=chave-geoapify
# GOOGLE_API_KEY=chave-google
# ORS_API_KEY=chave-openrouteservice
ROUTE_STRATEGY=tsp
OSRM_METRIC=duration
```

### Região padrão

```env
DEFAULT_CITY=Rio de Janeiro
DEFAULT_STATE=RJ
DEFAULT_COUNTRY=Brasil
FALLBACK_LAT=-22.9068
FALLBACK_LNG=-43.1729
DEFAULT_VIEWBOX=-43.8,-22.7,-43.0,-23.1
```

## Operação em produção no `pvserver`

A referência completa do servidor está em [README_SERVER.md](README_SERVER.md).

### Serviço

```bash
sudo systemctl status botentregador
sudo systemctl restart botentregador
sudo journalctl -u botentregador -f
```

O serviço executa:

```text
/home/pvserver/BotEntregador/venv/bin/python /home/pvserver/BotEntregador/main_multidelivery.py
```

### Cloudflare Tunnel

O hostname de produção deve apontar para:

```text
entregas.henriquedejesus.dev → http://localhost:8080
```

Verifique:

```bash
sudo systemctl status cloudflared
sudo journalctl -u cloudflared -f
curl http://127.0.0.1:8080/api/ping
curl https://entregas.henriquedejesus.dev/api/ping
```

### Atualização manual

```bash
cd ~/BotEntregador
git pull
source venv/bin/activate
pip install -r requirements.txt
cd webapp
npm install
npm run build
cd ..
sudo systemctl restart botentregador
```

Após atualizar, valide o serviço e o domínio antes de encerrar a manutenção.

## Diagnóstico rápido

### O domínio retorna 502

O Cloudflare está acessível, mas o processo local provavelmente caiu:

```bash
sudo systemctl status botentregador
sudo journalctl -u botentregador -n 100 --no-pager
curl http://127.0.0.1:8080/api/ping
```

Erro `401 Unauthorized` no Telegram não deve derrubar a aplicação. Confirme `TELEGRAM_ENABLED=0` quando o bot não for utilizado.

### Login retorna 401

Verifique:

- `ADMIN_USERNAME`;
- `ADMIN_PASSWORD_HASH`;
- `AUTH_SESSION_SECRET`;
- se o acesso está sendo feito por HTTPS;
- se o navegador não está bloqueando cookies.

Não coloque senha ou hash em logs.

### O Excel ou PDF não baixa

Confirme que o token ainda é válido e que as dependências estão instaladas:

```bash
python -c "import openpyxl, reportlab; print('exports ok')"
```

### O link da rota não abre

O link é temporário e depende da sessão/rota ainda existir. Gere um novo link pelo painel quando a rota for alterada ou expirar.

## Segurança e privacidade

- Nunca versione `.env` ou credenciais;
- rotacione qualquer segredo que tenha sido exposto;
- mantenha `TELEGRAM_ENABLED=0` se o bot não for usado;
- mantenha `DEBUG=False` em produção;
- restrinja CORS aos domínios necessários;
- use HTTPS;
- trate links públicos como credenciais temporárias;
- não compartilhe links de rota em grupos públicos;
- evite colocar dados de clientes diretamente na mensagem do WhatsApp;
- revise telefones, endereços e observações antes de compartilhar;
- faça backup do PostgreSQL e dos dados operacionais.

## Documentação complementar

- [Manual do usuário](docs/MANUAL_DO_USUARIO.md)
- [Servidor e Cloudflare Tunnel](README_SERVER.md)
- [Checklist de deploy](docs/DEPLOY_CHECKLIST.md)
- [Arquitetura](docs/ARCHITECTURE.md)
- [Arquitetura de romaneio e roteamento](docs/ARCHITECTURE_ROMANEIO_ROUTING.md)
- [APIs gratuitas sem cartão](docs/APIS_GRATUITAS_SEM_CARTAO.md)
- [Guia PWA offline](docs/PWA_OFFLINE_GUIDE.md)

## Estado atual

| Componente | Estado |
|---|---|
| Login administrativo próprio | Disponível |
| Telegram obrigatório | Não |
| Cadastro de WhatsApp | Disponível |
| Link temporário de rota | Disponível |
| Compartilhamento `wa.me` | Disponível |
| Excel por rota | Disponível |
| PDF por rota | Disponível |
| Mapa Leaflet | Disponível |
| WebSocket em tempo real | Disponível |
| Scanner e separação offline | Disponível |
| PostgreSQL | Disponível |
| Deploy no domínio próprio | Disponível |

## Roadmap

- revogação manual de links de rota;
- tela de expiração e renovação de link;
- atualização de dados do entregador sem depender do Telegram;
- confirmação de entrega opcional na página pública;
- notificações Web Push;
- integração oficial com WhatsApp Business API para envio automático de documentos;
- testes automatizados de API e frontend;
- observabilidade e métricas operacionais;
- suporte a múltiplos centros e cidades.

## Licença

Este projeto é privado e proprietário. Todos os direitos reservados.

## Contribuição

Antes de abrir uma alteração:

1. mantenha segredos fora do Git;
2. preserve compatibilidade com PostgreSQL e fallback local;
3. execute `git diff --check`;
4. compile o frontend quando alterar `webapp`;
5. valide o endpoint `/api/ping`;
6. documente mudanças de configuração.

Use mensagens de commit em português, seguindo Conventional Commits:

```text
feat(escopo): descreve a nova funcionalidade
fix(escopo): descreve a correção
docs(escopo): atualiza a documentação
```
