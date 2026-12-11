FROM node:20-alpine
WORKDIR /app

# Install only what the REST server needs — skip the msnodesqlv8/ssh2 native
# builds that the full package.json would pull in.
RUN npm install --no-save express@^5 mssql@^11

# Code + the board/console HTML + agent roster, preserving the paths
# task-server.js expects (__dirname/../_bmad/bmm/...).
COPY tools/task-server.js              /app/tools/task-server.js
COPY tools/task-notifier.js            /app/tools/task-notifier.js
COPY _bmad/bmm/tasks/ha-tasks.html     /app/_bmad/bmm/tasks/ha-tasks.html
COPY _bmad/bmm/tasks/ha-agents.html    /app/_bmad/bmm/tasks/ha-agents.html
COPY _bmad/bmm/tasks/ha-changelog.html /app/_bmad/bmm/tasks/ha-changelog.html
COPY _bmad/bmm/tasks/footer.js         /app/_bmad/bmm/tasks/footer.js
COPY _bmad/bmm/tasks/extras.js         /app/_bmad/bmm/tasks/extras.js
COPY _bmad/bmm/tasks/sidenav.js        /app/_bmad/bmm/tasks/sidenav.js
COPY _bmad/bmm/tasks/ha-settings.html  /app/_bmad/bmm/tasks/ha-settings.html
COPY tools/task-extras.js              /app/tools/task-extras.js
COPY tools/task-gitea.js               /app/tools/task-gitea.js
COPY _bmad/bmm/config.yaml             /app/_bmad/bmm/config.yaml

EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "require('http').get('http://localhost:3001/api/tasks/stats',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"

CMD ["node", "tools/task-server.js"]
