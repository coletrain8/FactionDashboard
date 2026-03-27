# Dockerfile - Nginx frontend

FROM nginx:alpine

# Set working directory
WORKDIR /srv/Docker/Torn/FactionDashboard/frontend

# Copy frontend files to nginx
COPY . /usr/share/nginx/html/

# Copy custom nginx configuration
COPY nginx.conf /etc/nginx/nginx.conf

# Expose port
EXPOSE 80

# Start nginx
CMD ["nginx", "-g", "daemon off;"]
