# Chat privado para duas pessoas

## Colocar no ar
Use uma hospedagem que rode Node.js 18 ou mais novo.
- Comando de build: nenhum (se for obrigatório, `npm install`)
- Comando de início: `npm start`
- Use uma única instância do servidor.
- Variáveis de ambiente (os logins ficam só aqui, nunca no código):
  `USUARIO1`, `SENHA1`, `USUARIO2`, `SENHA2` (senhas com 8 caracteres ou mais)

Opcional: `DATABASE_URL`, o endereço de um banco Postgres (ex.: Neon), para guardar as mensagens por 24 horas.

Use sempre o endereço `https://`.

## Testar no próprio computador
    USUARIO1=a SENHA1=troque-esta-1 USUARIO2=b SENHA2=troque-esta-2 npm start

Depois abra http://localhost:3000

## Instalar no iPhone e receber notificações (iOS 16.4 ou mais novo)
1. Abra o link no Safari, toque em Compartilhar e em "Adicionar à Tela de Início".
2. Abra pelo ícone, entre e toque em **Ativar**.
3. Façam isso nos dois aparelhos com o chat no ar ao mesmo tempo.

Trocar as senhas desativa os avisos até cada pessoa abrir o app de novo.
Opcional: a variável `CHAVE_NOTIFICACOES` (texto longo e aleatório) separa as chaves dos avisos das senhas.

## Privacidade
- A notificação diz só "Nova mensagem", sem o conteúdo. Ela passa pelos servidores da Apple.
- Não pede nome, e-mail ou telefone, e o código não registra IP.
- Mensagens (últimas 500) e fotos (últimas 40) somem depois de 24 horas.
- Com `DATABASE_URL`, ficam cifradas no banco; a chave vem das senhas (ou de `CHAVE_NOTIFICACOES`) e não é gravada lá. Sem ela, ficam só na memória e reiniciar apaga tudo.
- Se o servidor estiver desligado quando completar 24 horas, a cópia cifrada é apagada na próxima vez que ele ligar.
- Trocar as senhas torna ilegíveis as mensagens guardadas.
- Fotos são enviadas sem localização nem outros dados escondidos.
- A hospedagem pode registrar IPs, e quem controla o servidor pode, tecnicamente, acessar as mensagens. Não há criptografia de ponta a ponta.
