ARG NODE_IMAGE=node:22-alpine
FROM ${NODE_IMAGE}

# Create app directory
WORKDIR /usr/src/app

# Install app dependencies
COPY package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund

# Bundle app source
COPY . .

# Create logs directory
RUN mkdir -p logs && chown node:node logs

# Use non-root user
USER node

EXPOSE 4040

CMD [ "node", "./bin/www" ]
