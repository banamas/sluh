FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci || npm install
COPY . .
RUN npm run build

FROM nginx:1.27-alpine
COPY --from=build /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
# Write the API address the browser should use at container start.
CMD ["/bin/sh", "-c", "echo \"window.SLUH_CONFIG = { apiUrl: '${API_URL:-http://localhost:8000}' };\" > /usr/share/nginx/html/config.js && nginx -g 'daemon off;'"]
