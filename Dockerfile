FROM node:20-alpine AS builder

WORKDIR /app

COPY package*.json ./
RUN npm ci --ignore-scripts

COPY . .
RUN npm run build

FROM nginx:1.27-alpine

ENV RUNNER_FRAME_ANCESTORS="'self' http://localhost:* http://127.0.0.1:*" \
    RUNNER_CORP="same-origin" \
    RUNNER_SANDBOX_CORP="cross-origin"

COPY --from=builder /app/dist /usr/share/nginx/html
COPY nginx/security-headers.conf.template /etc/nginx/templates/security-headers.snippet.template
COPY nginx/default.conf.template /etc/nginx/templates/default.conf.template

RUN rm -f /etc/nginx/conf.d/default.conf \
    && sed -i 's/\r$//' /etc/nginx/templates/security-headers.snippet.template /etc/nginx/templates/default.conf.template

EXPOSE 4173

CMD ["nginx", "-g", "daemon off;"]
